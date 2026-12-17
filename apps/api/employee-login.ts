import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { canUsePortal } from './access.js';
import { limited, loadUser, startSession } from './auth.js';
import { customerMobile } from './customer-accounts.js';
import { db } from './db.js';
import { mailUsable, sendMail } from './mail.js';
import { zPassword } from './password.js';
import { smsUsable, sendSms } from './sms.js';
import { handle, HttpError, nowIso, parse } from './util.js';
import { outsideWorkspace } from './workspace-context.js';

// Never accept a customer challenge, a device token or a trusted browser as an employee factor.
export const employeeLoginRouter = Router();
type Portal = 'admin' | 'staff';
type Method = 'ENROL' | 'TOTP' | 'OTP' | 'RESET';
type Employee = {
  id: number; email: string | null; mobile: string | null; login_id: string; role: 'ADMIN' | 'STAFF';
  active: number; token_version: number; password_hash: string; password_expires_at: string | null;
};
type Factor = { secret: string; last_step: number };
type Challenge = {
  user_id: number; portal: Portal; method: Method; verifier: string; token_version: number; expires_at: string; attempts: number;
};

let key: Buffer;
export async function migrateEmployeeLogin() {
  const configured = process.env.MFA_ENCRYPTION_KEY;
  if (configured && !/^[0-9a-f]{64}$/i.test(configured))
    throw new Error('MFA_ENCRYPTION_KEY must contain 32 random bytes as 64 hex digits.');
  if (configured) key = Buffer.from(configured, 'hex');
  else {
    if (process.env.NODE_ENV === 'production') throw new Error('MFA_ENCRYPTION_KEY is required in production.');
    // A local SQLite demo must survive a restart without a configured key.
    await db.run('INSERT INTO app_secrets (key,value) VALUES (?,?) ON CONFLICT(key) DO NOTHING',
      ['local-employee-mfa', crypto.randomBytes(32).toString('hex')]);
    const local = await db.get<{ value: string }>('SELECT value FROM app_secrets WHERE key=?', ['local-employee-mfa']);
    if (!local) throw new Error('Could not initialise local MFA.');
    key = Buffer.from(local.value, 'hex');
  }
  await db.driver.script(`
    CREATE TABLE IF NOT EXISTS employee_factors (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      secret TEXT NOT NULL, last_step INTEGER NOT NULL, enrolled_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS employee_challenges (
      id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      portal TEXT NOT NULL, method TEXT NOT NULL, verifier TEXT NOT NULL, token_version INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0, expires_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS employee_challenges_expiry ON employee_challenges(expires_at);
    CREATE TABLE IF NOT EXISTS employee_login_events (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      portal TEXT NOT NULL, method TEXT NOT NULL, outcome TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS employee_login_history ON employee_login_events(user_id,created_at);
  `);
  // Old sessions may have been issued without checking the second factor.
  await db.tx(async () => {
    const added = await db.run('INSERT INTO schema_versions(name) VALUES (?) ON CONFLICT(name) DO NOTHING', ['employee-mfa-v1']);
    if (added.changes) await db.run("UPDATE users SET token_version=token_version+1 WHERE role IN ('ADMIN','STAFF')");
  });
}

// RFC 6238, SHA-1, 30-second period, 6 digits. A standard otpauth URI works offline.
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const binary = (n: number, size: number) => n.toString(2).padStart(size, '0');
function newSecret() {
  const bits = Array.from(crypto.randomBytes(20), b => binary(b, 8)).join('');
  return bits.match(/.{5}/g)!.map(group => alphabet[parseInt(group, 2)]).join('');
}
export function employeeTotp(secret: string, step = Math.floor(Date.now() / 30000)) {
  if (!/^[A-Z2-7]{32}$/.test(secret)) throw new Error('Invalid authenticator secret');
  const bits = Array.from(secret, c => binary(alphabet.indexOf(c), 5)).join('');
  const bytes = Buffer.from(bits.match(/.{8}/g)!.map(group => parseInt(group, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hash = crypto.createHmac('sha1', bytes).update(counter).digest();
  return String((hash.readUInt32BE(hash[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}

function seal(secret: string, userId: number) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from('employee:' + userId));
  const ciphertext = Buffer.concat([cipher.update(secret), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url');
}

function unseal(sealed: string, userId: number) {
  const buf = Buffer.from(sealed, 'base64url');
  const cipher = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
  cipher.setAAD(Buffer.from('employee:' + userId));
  cipher.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([cipher.update(buf.subarray(28)), cipher.final()]).toString('utf8');
}

function digest(id: string, code: string) {
  return crypto.createHmac('sha256', key).update('employee-otp:' + id + ':' + code).digest('hex');
}
const equal = (a: string, b: string) => crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const memberSelect = `SELECT u.id,u.mobile,u.login_id,u.role,u.active,u.token_version,u.password_hash,u.password_expires_at,e.email
  FROM users u JOIN employee_access e ON u.id=e.user_id WHERE u.role IN ('ADMIN','STAFF')`;

async function findEmployee(portal: Portal, login: string) {
  const rows = portal === 'admin'
    ? await db.all<Employee>(memberSelect + " AND u.role='ADMIN' AND lower(e.email)=? LIMIT 2", [login.toLowerCase()])
    : await db.all<Employee>(memberSelect + ' AND (upper(u.login_id)=? OR u.mobile=?) LIMIT 2',
      [login.toUpperCase(), customerMobile(login)]);
  return rows.length === 1 ? rows[0] : undefined;
}
const factor = (id: number) => db.get<Factor>('SELECT secret,last_step FROM employee_factors WHERE user_id=?', [id]);
const expired = (u: Employee) => u.password_expires_at && u.password_expires_at <= nowIso();
const log = (id: number, portal: Portal, method: string, outcome: string) =>
  db.run('INSERT INTO employee_login_events (user_id,portal,method,outcome,created_at) VALUES (?,?,?,?,?)',
    [id, portal, method, outcome, nowIso()]);
const invalid = () => new HttpError(401, 'Check your sign-in details or contact your administrator.');
const stale = () => new HttpError(410, 'This code is no longer valid. Start again.');
const blocked = () => new HttpError(429, 'Too many attempts. Try again in 15 minutes.');
const unavailable = () => new HttpError(503, 'Code delivery is unavailable. Contact your administrator for a password reset.');
const windowMs = 15 * 60_000;

// Per-account protection persists across restarts. IP caps also cover unknown accounts.
async function checkFailures(id: number, failure = blocked) {
  const count = await db.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM employee_login_events WHERE user_id=? AND outcome='FAILED' AND created_at>?",
    [id, new Date(Date.now() - windowMs).toISOString()]);
  if (Number(count?.n) >= 10) throw failure();
}

async function challenge(id: string, u: Employee, portal: Portal, method: Method, verifier: string) {
  await db.run('DELETE FROM employee_challenges WHERE expires_at<=?', [nowIso()]);
  await db.run(`INSERT INTO employee_challenges (id,user_id,portal,method,verifier,token_version,expires_at)
    VALUES (?,?,?,?,?,?,?)`, [id, u.id, portal, method, verifier, u.token_version, new Date(Date.now() + 5 * 60_000).toISOString()]);
}

async function signedIn(req: Request, res: Response, userId: number, version: number) {
  const user = await loadUser(userId, version);
  if (!user || user.role === 'STUDENT') throw invalid();
  const token = startSession(req, res, user.id, version);
  res.json({ user, token });
}

async function sendCode(u: Employee, code: string, reset: boolean) {
  if (u.role === 'STAFF' && u.mobile && smsUsable()) return sendSms(u.mobile, code);
  if (u.email && mailUsable()) return sendMail({
    to: u.email, subject: 'Everjoy Laundry employee verification',
    text: `Your code to ${reset ? 'reset your employee password' : 'sign in to the staff portal'} is ${code}. It expires in 5 minutes. Do not share this code with anyone.`,
  });
  if (u.mobile && smsUsable()) return sendSms(u.mobile, code);
  throw unavailable();
}

const loginSchema = z.object({
  login: z.string().trim().min(1).max(254), portal: z.enum(['admin', 'staff']),
  mode: z.enum(['password', 'otp', 'reset']).default('password'),
  password: z.string().min(1).max(128).optional(),
});
// A dummy bcrypt comparison keeps password checks similar for nonexistent employees.
const dummyHash = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 10);
employeeLoginRouter.post('/auth/employee/login', handle((req, res) => outsideWorkspace(async () => {
  const { portal, login, password, mode } = parse(loginSchema, req.body);
  if (portal === 'admin' && mode === 'otp') throw invalid();
  if (limited(`employee-login:${req.ip}`, 90, windowMs)) throw blocked();
  const employee = await findEmployee(portal, login);
  const id = crypto.randomBytes(32).toString('base64url');
  if (mode !== 'password') {
    const u = employee;
    const allowed = u?.active && await canUsePortal(u.id, portal);
    if (!smsUsable() && !mailUsable()) throw unavailable();
    if (limited('employee-send:' + req.ip, 20, windowMs)) throw blocked();
    // Do not reveal whether a given email or phone belongs to an employee.
    if (u && allowed && (mode === 'reset' || u.role === 'STAFF') && !limited('employee-send-account:' + u.id, 5, windowMs)) {
      const code = String(crypto.randomInt(1000000)).padStart(6, '0');
      await challenge(id, u, portal, mode === 'reset' ? 'RESET' : 'OTP', digest(id, code));
      try {
        await sendCode(u, code, mode === 'reset');
      } catch {
        await db.run('DELETE FROM employee_challenges WHERE id=?', [id]);
        await log(u.id, portal, mode.toUpperCase(), 'UNAVAILABLE');
      }
    }
    return res.json({ challenge: id, mfa: false });
  }

  if (!employee) {
    await bcrypt.compare(password ?? '', dummyHash);
    throw invalid();
  }
  const u = await db.tx(async () => {
    // Use the same account lock as code verification: both paths share the failure budget.
    await db.lockRow('users', employee.id);
    const current = await findEmployee(portal, login);
    if (current?.id !== employee.id) return null;
    await checkFailures(current.id);
    const allowed = current.active && await canUsePortal(current.id, portal);
    const matches = await bcrypt.compare(password ?? '', current.password_hash);
    if (!allowed || !password || !matches || expired(current)) {
      await log(current.id, portal, 'PASSWORD', 'FAILED');
      return null;   // Commit the failure before returning an authentication error.
    }
    return current;
  });
  if (!u) throw invalid();
  if (u.role === 'ADMIN') {
    // Also require MFA when an administrator enters via the counter portal.
    const enrolled = await factor(u.id);
    const secret = enrolled ? '' : newSecret();
    await challenge(id, u, portal, enrolled ? 'TOTP' : 'ENROL', enrolled ? '' : seal(secret, u.id));
    const label = encodeURIComponent('Everjoy Laundry') + ':' + encodeURIComponent(u.email ?? u.login_id);
    const uri = 'otpauth://totp/' + label + '?secret=' + secret + '&issuer=Everjoy%20Laundry&digits=6&period=30';
    return res.json({ challenge: id, mfa: true, ...(enrolled ? {} : { setup: { uri, secret } }) });
  }
  await log(u.id, portal, 'PASSWORD', 'SUCCESS');
  await signedIn(req, res, u.id, u.token_version);
})));

const verifySchema = z.object({
  challenge: z.string().length(43), code: z.string().regex(/^\d{6}$/, 'Enter the six-digit code.'),
  newPassword: zPassword(8).optional(),
});

employeeLoginRouter.post('/auth/employee/verify', handle((req, res) => outsideWorkspace(async () => {
  const { challenge: id, code, newPassword } = parse(verifySchema, req.body);
  if (limited('employee-verify:' + req.ip, 90, windowMs)) throw blocked();
  const pending = await db.get<{user_id: number}>('SELECT user_id FROM employee_challenges WHERE id=?', [id]);
  if (!pending) throw stale();

  const result = await db.tx(async () => {
    await db.lockRow('users', pending.user_id);
    const c = await db.get<Challenge>('SELECT * FROM employee_challenges WHERE id=?', [id]);
    if (!c || c.expires_at <= nowIso()) throw stale();
    const isReset = c.method === 'RESET';
    // Reset IDs are also issued without a stored challenge. Hide reset failures before factor proof.
    const limitError = isReset ? stale : blocked;
    if (c.attempts >= 5) throw limitError();
    const u = await db.get<Employee>(memberSelect + ' AND u.id=?', [c.user_id]);
    if (!u?.active || u.token_version !== c.token_version || !(await canUsePortal(u.id, c.portal))) throw stale();
    if (!isReset && newPassword) throw new HttpError(400, 'Check your password reset details.');
    await checkFailures(u.id, limitError);
    let valid = false;
    if (c.method === 'ENROL' || c.method === 'TOTP') {
      if (u.role !== 'ADMIN' || expired(u)) throw stale();
      const enrolled = await factor(u.id);
      // Another tab may have just enrolled this employee. Never overwrite the active secret.
      if ((c.method === 'ENROL') === !!enrolled) throw stale();
      const sealed = enrolled?.secret ?? c.verifier;
      const secret = unseal(sealed, u.id);
      const current = Math.floor(Date.now() / 30000);
      const step = [current, current - 1, current + 1].find(n => n > (enrolled?.last_step ?? -1) && equal(employeeTotp(secret, n), code));
      if (step !== undefined) {
        if (enrolled) await db.run('UPDATE employee_factors SET last_step=? WHERE user_id=?', [step, u.id]);
        else await db.run('INSERT INTO employee_factors (user_id,secret,last_step,enrolled_at) VALUES (?,?,?,?)', [u.id, sealed, step, nowIso()]);
        valid = true;
      }
    } else {
      if (c.method === 'OTP' && u.role !== 'STAFF') throw stale();
      valid = equal(c.verifier, digest(id, code));
    }
    if (!valid) {
      // Commit failed attempts as well, so parallel guesses cannot share a try.
      await db.run('UPDATE employee_challenges SET attempts=attempts+1 WHERE id=?', [id]);
      await log(u.id, c.portal, c.method, 'FAILED');
      return isReset ? stale() : new HttpError(400, 'Code incorrect or already used. Try a fresh code.');
    }
    if (isReset && !newPassword) throw new HttpError(400, 'Check your password reset details.');
    await db.run('DELETE FROM employee_challenges WHERE id=?', [id]);
    if (isReset) {
      // A reset never signs in the employee or clears their enrolled authenticator.
      await db.run(`UPDATE users SET password_hash=?,must_change_password=0,password_expires_at=NULL,
        token_version=token_version+1 WHERE id=?`, [await bcrypt.hash(newPassword!, 10), u.id]);
      await db.run('DELETE FROM employee_challenges WHERE user_id=?', [u.id]);
    }
    await log(u.id, c.portal, c.method, 'SUCCESS');
    return c;
  });
  if (result instanceof HttpError) throw result;
  if (result.method === 'RESET') return res.json({ reset: true });
  await signedIn(req, res, result.user_id, result.token_version);
})));

import crypto from 'node:crypto';
import { studentCodeKey } from './auth.js';
import { db, logActivity } from './db.js';
import { mailUsable, sendMail } from './mail.js';
import { claimHash } from './routes/public.js';
import { HttpError, nowIso } from './util.js';
import { currentWorkspace, workspaceId } from './workspace-context.js';

export const BATCH_SIZE = 200;
export const placeholders = (count: number) => Array(count).fill('?').join(',');
export const valueRows = (rows: unknown[][]) => rows.map(row => '(' + placeholders(row.length) + ')').join(',');
export function* batches<T>(rows: T[]) {
  for (let start = 0; start < rows.length; start += BATCH_SIZE) yield rows.slice(start, start + BATCH_SIZE);
}

const binding = (id: number) => Buffer.from(`student:${workspaceId()}:${id}`);

export function issueStudentCode(id: number) {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const raw = Array.from({ length: 8 }, () => alphabet[crypto.randomInt(alphabet.length)]).join('');
  const code = `${raw.slice(0, 4)}-${raw.slice(4)}`;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', studentCodeKey(), iv);
  cipher.setAAD(binding(id));
  const encrypted = Buffer.concat([cipher.update(code), cipher.final()]);
  const box = Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
  return { code, hash: claimHash(code), box, expires: new Date(Date.now() + 30 * 86400000).toISOString() };
}

function openCode(id: number, box: string | null) {
  if (!box) return null;
  try {
    const bytes = Buffer.from(box, 'base64url');
    const cipher = crypto.createDecipheriv('aes-256-gcm', studentCodeKey(), bytes.subarray(0, 12));
    cipher.setAAD(binding(id));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString();
  } catch {
    return null;
  }
}

const ELIGIBLE = "u.active = 1 AND st.status = 'ACTIVE' AND st.kind != 'WALKIN' AND st.claimable = 1 AND st.claimed_at IS NULL AND st.left_at IS NULL";
const FROM = 'FROM students st JOIN users u ON u.id = st.user_id';

export async function reissueStudentCodes(actorId: number, ids?: number[]) {
  return db.tx(async () => {
    const requested = ids ? [...new Set(ids)].sort((a, b) => a - b)
      : (await db.all<{ user_id: number }>(`SELECT st.user_id ${FROM} WHERE ${ELIGIBLE} ORDER BY st.user_id`)).map(r => r.user_id);
    const codes = [];
    for (const batch of batches(requested)) {
      await db.lockUsers(batch);
      const students = await db.all<{ user_id: number; id_card_no: string; name: string; email: string | null }>(
        `SELECT st.user_id, st.id_card_no, u.name, st.email ${FROM} WHERE ${ELIGIBLE} AND st.user_id IN (${placeholders(batch.length)})`, batch);
      const issued = students.map(student => ({ student, ...issueStudentCode(student.user_id) }));
      if (!issued.length) continue;
      const rows = issued.map(c => [c.student.user_id, c.hash, c.box, c.expires]);
      await db.run(`WITH codes(id, hash, box, expires) AS (VALUES ${valueRows(rows)})
        UPDATE students AS st SET claim_hash = codes.hash, claim_code_box = codes.box, claim_expires_at = codes.expires,
          claim_ticket_hash = NULL, claim_ticket_until = NULL, claim_invite_key = NULL, claim_invite_attempt_at = NULL, claim_invite_sent_at = NULL
        FROM codes WHERE st.workspace_id = ${workspaceId()} AND st.user_id = CAST(codes.id AS INTEGER)`, rows.flat());
      await db.run(`UPDATE users SET token_version = token_version + 1 WHERE workspace_id = ${workspaceId()} AND id IN (${placeholders(issued.length)})`,
        issued.map(c => c.student.user_id));
      codes.push(...issued.map(c => ({ idCardNo: c.student.id_card_no, name: c.student.name, code: c.code, expires: c.expires, hasEmail: !!c.student.email })));
    }
    await logActivity(actorId, 'CLAIM_CODES_REISSUED', 'student', null, `${codes.length} codes issued`);
    return { codes, skipped: requested.length - codes.length };
  });
}

type CodeRow = { user_id: number; id_card_no: string; name: string; email: string | null; claim_hash: string | null;
  claim_code_box: string | null; claim_expires_at: string | null; claim_invite_key: string | null;
  claim_invite_attempt_at: string | null; claim_invite_sent_at: string | null };

const codeRow = (id: number) => db.get<CodeRow>(`SELECT st.user_id, st.id_card_no, u.name, st.email, st.claim_hash,
  st.claim_code_box, st.claim_expires_at, st.claim_invite_key, st.claim_invite_attempt_at, st.claim_invite_sent_at
  ${FROM} WHERE st.user_id = ? AND ${ELIGIBLE}`, [id]);

export function usableStudentCode(row: Pick<CodeRow, 'user_id' | 'claim_code_box' | 'claim_hash' | 'claim_expires_at'>, supplied?: string) {
  const code = supplied ?? openCode(row.user_id, row.claim_code_box);
  if (!code || row.claim_hash !== claimHash(code) || !row.claim_expires_at || row.claim_expires_at <= nowIso())
    return null;
  return { code, expires: row.claim_expires_at };
}

function currentCode(row: CodeRow | undefined, supplied?: string) {
  if (!row) throw new HttpError(409, 'Only unclaimed accounts can use an access code.');
  const usable = usableStudentCode(row, supplied);
  if (!usable)
    throw new HttpError(409, supplied ? 'This claim code has expired, changed or already been used.' : 'Generate a new code for this student first.');
  return { idCardNo: row.id_card_no, name: row.name, ...usable, hasEmail: !!row.email };
}

export async function viewStudentCode(id: number) {
  return currentCode(await codeRow(id));
}

export async function sendStudentCode(actorId: number, target: { studentId: number } | { idCardNo: string; code: string }, resend = false) {
  const place = currentWorkspace();
  if (place.kind !== 'CAMPUS' || place.status !== 'ACTIVE') throw new HttpError(409, 'Choose an active campus to send invitations.');
  if (!mailUsable()) throw new HttpError(503, 'Email sending is unavailable. Configure the verified sender in Render.');
  const attempt = nowIso();
  const reservation = await db.tx(async () => {
    const id = 'studentId' in target ? target.studentId : (await db.get<{ user_id: number }>('SELECT user_id FROM students WHERE id_card_no = ?', [target.idCardNo]))?.user_id;
    if (!id) throw new HttpError(404, 'Student not found in this campus.');
    await db.lockRow('users', id);
    const row = await codeRow(id);
    if (!row) {
      if ('studentId' in target) return { state: 'INELIGIBLE' as const };
      throw new HttpError(409, 'This claim code has expired, changed or already been used.');
    }
    if (!row.email && 'studentId' in target) return { state: 'NO_EMAIL' as const };
    const code = currentCode(row, 'code' in target ? target.code : undefined);
    if (!row.email) return { state: 'NO_EMAIL' as const };
    const key = crypto.createHash('sha256').update(claimHash(code.code) + ':' + row.email.toLowerCase()).digest('hex');
    if (row.claim_invite_key === key) {
      if (row.claim_invite_attempt_at && Date.parse(attempt) - Date.parse(row.claim_invite_attempt_at) < 120_000)
        throw new HttpError(409, 'An invitation send is in progress. Wait briefly before retrying.');
      if (row.claim_invite_sent_at && !resend) return { state: 'ALREADY_SENT' as const };
      if (row.claim_invite_sent_at && Date.parse(attempt) - Date.parse(row.claim_invite_sent_at) < 30_000)
        throw new HttpError(429, 'Wait 30 seconds before resending an invitation.');
    }
    await db.run(`UPDATE students SET claim_invite_key=?, claim_invite_attempt_at=?,
      claim_invite_sent_at=CASE WHEN claim_invite_key=? THEN claim_invite_sent_at ELSE NULL END
      WHERE workspace_id=? AND user_id=?`, [key, attempt, key, place.id, id]);
    return { state: 'RESERVED' as const, id, key, email: row.email, ...code };
  });
  if (reservation.state !== 'RESERVED') return { state: reservation.state };

  const site = (process.env.CUSTOMER_URL || 'http://localhost:5173').replace(/\/+$/, '');
  const expires = new Intl.DateTimeFormat('en-IN', { timeZone: place.timezone, dateStyle: 'long', timeStyle: 'short' }).format(new Date(reservation.expires));
  const text = [
    `Hello ${reservation.name},`, '',
    `The laundry office at ${place.name} has set up your Everjoy Laundry account.`, '',
    `Student ID: ${reservation.idCardNo}`, `Your one-time claim code: ${reservation.code}`, `Expires: ${expires} (${place.timezone})`, '',
    `1. Open ${site}/#/claim in your browser.`,
    `2. Choose ${place.name} if asked. Enter your student ID and claim code, then tap Register.`,
    '3. Set and confirm a password, then complete any profile details the app asks for.',
    '4. From then on, sign in to the website or app using your student ID and password.', '',
    'Keep your one-time code private. Contact your campus laundry counter for help.', 'Everjoy Laundry',
  ].join('\n');
  const where = 'WHERE workspace_id=? AND user_id=? AND claim_invite_key=? AND claim_invite_attempt_at=?';
  const params = [place.id, reservation.id, reservation.key, attempt];
  try {
    await sendMail({ to: reservation.email, subject: 'Activate your Everjoy Laundry account', text });
  } catch {
    await db.run(`UPDATE students SET claim_invite_attempt_at=NULL ${where}`, params);
    throw new HttpError(502, 'The email provider could not accept this invitation. Retry this address.');
  }
  await db.run(`UPDATE students SET claim_invite_sent_at=?, claim_invite_attempt_at=NULL ${where}`, [nowIso(), ...params]);
  await logActivity(actorId, 'STUDENT_INVITE_SENT', 'student', reservation.idCardNo);
  return { state: 'SENT' as const };
}

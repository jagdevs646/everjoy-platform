import { customerMobile } from './customer-accounts.js';
import { db } from './db.js';
import { mailUsable } from './mail.js';
import { checkStudentEmail } from './otp.js';
import { smsUsable } from './sms.js';
import { HttpError } from './util.js';
import { currentWorkspace, workspaceId } from './workspace-context.js';

type CustomerIdentity = {
  id: number; login_id: string; account_type: 'MEMBER' | 'CUSTOMER'; password_hash: string;
  active: number; token_version: number; claimable: number; password_expires_at: string | null;
  mobile: string | null; email: string | null; verified_at: string | null; approved: number;
};

export const normaliseLogin = (v: string) => v.trim().toUpperCase().replace(/\s+/g, '');

/** Never resolve a public login across institutions, through an employee account or via a walk-in. */
export async function findCustomer(login: string | number): Promise<CustomerIdentity | undefined> {
  const byId = typeof login === 'number';
  const mobile = byId ? null : customerMobile(login);
  const fields = 'u.id,u.login_id,u.active,u.account_type,u.password_hash,u.password_expires_at,u.token_version';
  if (currentWorkspace().kind === 'RETAIL') {
    if (!byId && !mobile) return;
    return db.get<CustomerIdentity>(`SELECT ${fields}, c.mobile, c.email, c.verified_at, 0 AS claimable, 1 AS approved
      FROM users u JOIN customers c ON c.user_id=u.id AND c.workspace_id=u.workspace_id
      WHERE u.workspace_id=? AND u.role='STUDENT' AND u.account_type='CUSTOMER' AND ${byId ? 'u.id=?' : 'c.mobile=?'}`,
      [workspaceId(), byId ? login : mobile]);
  }
  const base = `SELECT ${fields}, u.mobile, st.email, st.email_verified_at AS verified_at, st.claimable,
    CASE WHEN st.status='ACTIVE' THEN 1 ELSE 0 END AS approved
    FROM users u JOIN students st ON st.user_id=u.id AND st.workspace_id=u.workspace_id
    WHERE u.workspace_id=? AND u.role='STUDENT' AND u.account_type='MEMBER' AND st.left_at IS NULL`;
  if (byId) return db.get<CustomerIdentity>(base + ' AND u.id=?', [workspaceId(), login]);
  const key = normaliseLogin(login);
  // A numeric student ID may also be someone else's mobile. Exact login / card IDs
  // win. Shared family mobiles never select an arbitrary person.
  const exact = await db.all<CustomerIdentity>(base + ' AND (u.login_id=? OR st.id_card_no=? OR lower(st.email)=?) LIMIT 2',
    [workspaceId(),key,key,login.trim().toLowerCase()]);
  if (exact.length || !mobile) return exact.length === 1 ? exact[0] : undefined;
  const matches = await db.all<CustomerIdentity>(base + ' AND u.mobile=? LIMIT 2', [workspaceId(),mobile]);
  return matches.length === 1 ? matches[0] : undefined;
}

/** OTP-only access must use a trusted, current destination. Ignore any contact details in the request. */
export async function otpDestination(u: CustomerIdentity | undefined) {
  if (!u?.active || u.claimable) return;
  // A registered retail mobile is unique per outlet. Campus mobiles may be shared.
  if (smsUsable() && u.approved && u.mobile && customerMobile(u.mobile) === u.mobile) {
    const shared = u.account_type === 'MEMBER' && await db.get(
      "SELECT 1 FROM users WHERE workspace_id=? AND role='STUDENT' AND mobile=? AND id<>? LIMIT 1",
      [workspaceId(),u.mobile,u.id]);
    if (!shared) return 'sms:' + u.mobile;
  }
  if (!u.email || !u.verified_at || !mailUsable()) return;
  if (u.account_type === 'MEMBER') {
    try { await checkStudentEmail(u.email); }
    catch (e) { if (e instanceof HttpError && e.status === 400) return; throw e; }
  }
  return u.email;
}

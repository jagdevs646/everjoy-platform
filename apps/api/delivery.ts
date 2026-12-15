import { db, logActivity } from './db.js';
import type { AuthUser } from './auth.js';
import type { Settings } from './rules.js';
import { HttpError } from './util.js';
import { currentWorkspace, workspaceId } from './workspace-context.js';

export async function deliveryAllowed(user: AuthUser, settings: Settings) {
  const w = currentWorkspace();
  if (!settings.home_delivery || user.workspace_id !== w.id || user.role !== 'STUDENT' || w.status !== 'ACTIVE') return false;
  if (w.kind === 'CAMPUS') return !user.account_type && user.student_status === 'ACTIVE' && !user.complete_profile;
  if (user.account_type !== 'CUSTOMER') return false;
  return customerAccess(user.id, settings.delivery_selected_only);
}

export async function customerAccess(id: number, selectedOnly: boolean) {
  const row = await db.get('SELECT allowed FROM delivery_access WHERE user_id=?', [id]);
  return row ? !!row.allowed : !selectedOnly;
}

// Link inside the invoice transaction. A stale counter or a cancelled request rolls the entire intake back.
export async function linkBooking(id: number, user: number, order: number, actor: number) {
  const result = await db.run(`UPDATE home_bookings SET state='LINKED',order_id=?
    WHERE workspace_id=? AND id=? AND user_id=? AND state='ACCEPTED' AND order_id IS NULL`,
    [order,workspaceId(),id,user]);
  if (!result.changes) throw new HttpError(409,'This pickup is no longer available for that account. Refresh the booking list.');
  await logActivity(actor,'PICKUP_RECEIVED','home_booking',id,String(order));
}

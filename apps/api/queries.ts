import {attachSlips} from './slips.js';
import { needsStaffReply } from './order-chat.js';
import { db } from './db.js';
import crypto from 'node:crypto';
import { QR_STEP_SECONDS, formatCard, getSettings, matchSeries, openBasketCards, orderKeys, qrSignature } from './rules.js';
import { awaitingSql, codeKey, dayKey, HttpError, likeContains, MAX_ID, nowIso } from './util.js';
import {columnQuery,tablePage} from './table-page.js';
import { signoffsFor } from './signoff.js';

/* Columns safe to show staff/admin. qr_token and request_id are never listed.
   The late flag takes one `?` (the current time), bound before any WHERE params. */
const ORDER_COLS = `(SELECT b.state FROM home_bookings b WHERE b.order_id=o.id) AS delivery_state, o.id, o.order_no, o.student_id, o.hostel_name, o.room_no, o.mobile, o.weight_kg, o.clothes_count, o.service, o.note,
  o.status, o.within_kg, o.extra_kg, o.amount, o.payment_status, o.paid_method, o.paid_ref, o.paid_at, o.received_at, o.day_key,
  o.expected_at, o.ready_at, o.delivered_at, o.returned_count, o.cancel_reason, o.deleted_at, o.cooldown_override_until, o.basket_cards, o.laundry_office_id,
  lo.name AS laundry_office_name, lo.location AS laundry_office_location,
  o.service_id, o.service_name, o.unit, o.rate, o.charge_note, o.account_tag, o.customer_type, o.intake_mode, o.payment_at, o.payment_until, o.subtotal, o.express_fee, o.gst_rate, o.gst_amount,
  CASE WHEN u.account_type='GUEST' THEN 'WALKIN' WHEN u.account_type='CUSTOMER' THEN 'CUSTOMER' ELSE st.kind END AS customer_kind, o.tag_no, u.photo AS student_photo,
  o.dropoff_ack, o.dropoff_ack_at, o.pickup_ack, o.pickup_ack_at, o.dropoff_needed,
  u.name AS student_name, CASE WHEN o.customer_type='STUDENT' THEN st.id_card_no END AS id_card_no, rb.name AS received_by_name, dl.name AS delivered_by_name,
  CASE WHEN o.status IN ('RECEIVED','WASHING') AND o.expected_at < ? THEN 1 ELSE 0 END AS late`;
const ORDER_FROM = `FROM orders o JOIN users u ON u.id = o.student_id LEFT JOIN students st ON st.user_id = o.student_id
  LEFT JOIN actor_names rb ON rb.id = o.received_by LEFT JOIN actor_names dl ON dl.id = o.delivered_by
  LEFT JOIN laundry_offices lo ON lo.id = o.laundry_office_id AND lo.workspace_id = o.workspace_id`;

export type OrderFilters = {
  bySlip?:string;
  status?: string; q?: string; from?: string; to?: string; hostel?: string; payment?: string; studentId?: number;
  laundryOffice?: number; limit?: number; offset?: number; account_tag?:string; customerType?:string; customerId?:number; includeDeleted?: boolean; columns?:string; directoryFields?:boolean;
};

/** WHERE clause and its positional params, in the order the `?`s appear. */
export function orderWhere(f: OrderFilters, now: string) {
  const where: string[] = [];
  const p: unknown[] = [];
  if (!f.includeDeleted && f.status !== 'CANCELLED') where.push('o.deleted_at IS NULL');
  const waiting = awaitingSql('o.');
  if (f.status === 'AGED_READY') {
    where.push("o.status = 'READY' AND o.ready_at < ?");
    p.push(new Date(Date.parse(now) - 3 * 86400_000).toISOString());
  } else if (f.status === 'AGED_UNSIGNED') {
    where.push(`${waiting} AND o.dropoff_ack IS NULL AND o.received_at < ?`);
    p.push(new Date(Date.parse(now) - 12 * 3600_000).toISOString());
  } else if (f.status === 'OPEN') where.push(`o.status IN ('RECEIVED','WASHING','READY')`);
  // Clothes taken in, but the student has not confirmed with the code (or disputes): not received yet.
  else if (f.status === 'UNCONFIRMED' || f.status === 'UNSIGNED') where.push(waiting);
  else if (f.status === 'DISPUTED') where.push(`o.status IN ('RECEIVED','WASHING','READY') AND o.dropoff_ack = 'DISPUTED'`);
  else if (f.status === 'LATE') { where.push(`o.status IN ('RECEIVED','WASHING') AND o.expected_at < ?`); p.push(now); }
  else if (f.status==='COOLDOWN') where.push("o.cooldown_override_until IS NOT NULL AND o.status!='CANCELLED'");
  else if (f.status==='PAID_UPI') where.push("o.paid_method='UPI' AND o.payment_status='PAID' AND o.status!='CANCELLED'");
  else if (f.status==='MESSAGES') where.push(`o.status IN ('RECEIVED','WASHING','READY') AND ${needsStaffReply}`);
  else if(f.bySlip && ['RECEIVED','WASHING','READY'].includes(f.status||'')){
    where.push("(o.status=? OR (o.status IN ('RECEIVED','WASHING','READY') AND EXISTS (SELECT 1 FROM invoice_items i WHERE i.order_id=o.id AND i.slip_status=?)))");
    p.push(f.status,f.status);
  }
  else if (f.status) { where.push('o.status = ?'); p.push(f.status); }
  if (f.laundryOffice===0) where.push('o.laundry_office_id IS NULL');
  else if (f.laundryOffice!==undefined) { where.push('o.laundry_office_id=?'); p.push(f.laundryOffice); }
  if (f.payment) { where.push('o.payment_status = ?'); p.push(f.payment); }
  if (f.payment === 'DUE') where.push("o.status != 'CANCELLED'");
  if (f.hostel) { where.push('o.hostel_name = ?'); p.push(f.hostel); }
  if (f.from) { where.push('o.day_key >= ?'); p.push(f.from); }
  if (f.to) { where.push('o.day_key <= ?'); p.push(f.to); }
  if(f.account_tag){where.push('o.account_tag=?');p.push(f.account_tag);}
  if (f.customerType) { where.push('o.customer_type = ?'); p.push(f.customerType); }
  if (f.customerId) { where.push("o.customer_type='NON_STUDENT' AND o.student_id = ?"); p.push(f.customerId); }
  if (f.studentId) { where.push('o.student_id = ?'); p.push(f.studentId); }
  if (f.q) {
    const q = f.q.trim();
    const like = likeContains(q);
    where.push(`(o.order_key = ? OR LOWER(o.order_no) LIKE LOWER(?) ESCAPE '\\' OR o.tag_key = ? OR LOWER(o.tag_no) LIKE LOWER(?) ESCAPE '\\'
      OR EXISTS (SELECT 1 FROM invoice_items i WHERE i.order_id=o.id AND (i.tag_key=? OR LOWER(i.tag_no) LIKE LOWER(?) ESCAPE '\\'))
      OR LOWER(st.id_card_no) LIKE LOWER(?) ESCAPE '\\' OR LOWER(u.name) LIKE LOWER(?) ESCAPE '\\' OR o.room_no = ? OR LOWER(o.mobile) LIKE LOWER(?) ESCAPE '\\')`);
    p.push(codeKey(q), like, codeKey(q), like, codeKey(q), like, like, like, q, like);
  }
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', p };
}

export async function orderQueueTotal(filters: OrderFilters, now: string, sum = false) {
  const { sql, p } = orderWhere(filters, now);
  const measure = sum ? 'COALESCE(SUM(o.amount), 0)' : 'COUNT(*)';
  const result = await db.get<{ total: number }>(`SELECT ${measure} AS total FROM orders o ${sql}`, p);
  return Number(result?.total ?? 0);
}

const orderGridColumns = {
  order:'order_no',card:"COALESCE(NULLIF(basket_cards,''),tag_no)",promised:'expected_at',
  person:'LOWER(student_name)',mobile:'mobile','student-id':'id_card_no',room:'room_no',hostel:'hostel_name',
  service:'LOWER(service_name)',clothes:'clothes_count',kg:'weight_kg',
  status:"CASE WHEN delivery_state='DISPATCHED' AND status='READY' THEN 'Out for delivery' WHEN late=1 THEN 'Late' WHEN status='DELIVERED' THEN 'Handed over' ELSE status END",
  payment:"CASE WHEN amount=0 THEN NULL WHEN payment_status='DUE' THEN 'Due' ELSE payment_status END",
  'handed-over':'delivered_at',cooldown:"CASE WHEN cooldown_override_until IS NOT NULL THEN 'Taken during cooldown' END",
  confirmation:"COALESCE(dropoff_ack,'') || ' ' || COALESCE(pickup_ack,'')",
  'account-type':'account_tag',office:'laundry_office_name',received:'received_at',ready:'ready_at',
  amount:'amount',paid:'paid_at',method:'paid_method',reference:'paid_ref',subtotal:'subtotal',
  gst:'gst_amount',express:'express_fee',returned:'returned_count',notes:'note',
  'received-by':'received_by_name','delivered-by':'delivered_by_name',
  'cancel-reason':'cancel_reason',unit:'unit',rate:'rate','price-notes':'charge_note',
  'dropoff-check':'dropoff_ack','pickup-check':'pickup_ack','within-kg':'within_kg','extra-kg':'extra_kg',
};

export async function listOrders(f: OrderFilters) {
  const now = nowIso();
  const { sql, p } = orderWhere(f, now);
  const limit = Math.min(Math.max(Math.trunc(Number(f.limit)) || 50, 1), 5000);
  const offset = Math.max(Math.trunc(Number(f.offset)) || 0, 0);
  const people=f.directoryFields?
    ", CASE WHEN o.customer_type='STUDENT' THEN st.email ELSE (SELECT c.email FROM customers c WHERE c.user_id=o.student_id) END AS customer_email, (SELECT c.address FROM customers c WHERE c.user_id=o.student_id) AS customer_address":'';
  const columns=f.directoryFields?{...orderGridColumns,'customer-email':'LOWER(customer_email)','customer-address':'customer_address'}:orderGridColumns;
  if(f.columns)return tablePage(`SELECT ${ORDER_COLS}${people} ${ORDER_FROM} ${sql}`,[now,...p],f.columns,columns,'id DESC',limit,offset);
  const rows = await db.all(`SELECT ${ORDER_COLS}${people} ${ORDER_FROM} ${sql} ORDER BY o.id DESC LIMIT ? OFFSET ?`, [now, ...p, limit, offset]);
  const total = (await db.get<{ c: number }>(`SELECT COUNT(*) AS c ${ORDER_FROM} ${sql}`, p))!.c;
  if(f.bySlip)await attachSlips(rows);
  return { rows, total };
}

export async function orderDetail(id: number, opts: { includeQr?: boolean } = {}): Promise<Record<string, any>> {
  const o = await db.get<Record<string, unknown>>(`SELECT ${ORDER_COLS}${opts.includeQr ? ', o.qr_token' : ''} ${ORDER_FROM} WHERE o.id = ?`, [nowIso(), id]);
  if (!o) throw new HttpError(404, 'Order not found.');
  const events = await db.all(`SELECT e.type, e.note, e.at, u.name AS by_name, u.role AS by_role FROM order_events e LEFT JOIN actor_names u ON u.id = e.by_user WHERE e.order_id = ? ORDER BY e.id`, [id]);
  const signoffs = await signoffsFor(id, !!opts.includeQr);
  // Codes the counter is waiting for (staff see the status, never the code).
  const requests = opts.includeQr ? [] : (await db.all<Record<string, unknown> & { expires_at: string; slip_tags_json: string | null }>(`SELECT r.kind,r.slip_tag,r.slip_tags_json,r.returned_count, r.note, r.pay_method, r.pay_ref, r.status, r.reason, r.tries,
      r.created_at, r.expires_at, u.name AS staff_name FROM confirm_requests r JOIN actor_names u ON u.id = r.staff_id WHERE r.order_id = ? AND r.expires_at > ?`, [id, nowIso()]))
    .map(({slip_tags_json, ...r}) => ({ ...r, slip_tags: slip_tags_json ? JSON.parse(slip_tags_json) : undefined, seconds_left: Math.max(0, Math.round((Date.parse(r.expires_at) - Date.now()) / 1000)) }));
  const items = await db.all('SELECT line_no,service_id,service_name,garment,unit,rate,weight_kg,clothes_count,amount,within_kg,extra_kg,tag_no,condition_note,care_note FROM invoice_items WHERE order_id=? ORDER BY line_no',[id]);
  await attachSlips([o]);
  return { ...o, items, events, signoffs, confirm_requests: requests };
}

export async function findOrderByCode(code: string, garmentTags = false) {
  const raw = code.trim();
  if (raw.toUpperCase().startsWith('EJG1:')) {
    if (!garmentTags) throw new HttpError(426, 'Open the latest counter screen to scan garment tags.');
    const match = /^EJG1:([1-9]\d{0,9})\.([1-9]\d?)\.([1-9]\d{0,2})$/i.exec(raw);
    if (!match) throw new HttpError(404, 'Garment tag not found.');
    const [, orderText, lineText, pieceText] = match;
    const [order, line, piece] = [orderText, lineText, pieceText].map(Number);
    if (order > MAX_ID) throw new HttpError(404, 'Garment tag not found.');
    const item = await db.get<{ order_id: number }>(`SELECT i.order_id
      FROM invoice_items i JOIN orders o ON o.id=i.order_id
      WHERE i.order_id=? AND i.line_no=? AND i.clothes_count >= ? AND o.deleted_at IS NULL`, [order, line, piece]);
    if (!item) throw new HttpError(404, 'Garment tag not found.');
    return { id: item.order_id, via: 'GARMENT' as const, garment_match: { line_no: line, piece_no: piece } };
  }
  if (raw.startsWith('EJ2:')) {
    // Rotating slip QR: right order, right signature, made within the last ~2 minutes (phone clocks drift a little).
    const m = /^EJ2:(\d{1,10})\.(\d{1,12})\.([A-Za-z0-9_-]{16})$/.exec(raw);
    const row = m ? await db.get<{ id: number; qr_token: string }>('SELECT id, qr_token FROM orders WHERE id = ?', [Number(m[1])]) : undefined;
    if (!m || !row) throw new HttpError(404, 'This QR is not a valid Everjoy slip. Do not hand over clothes.');
    const step = Number(m[2]);
    const now = Math.floor(Date.now() / 1000 / QR_STEP_SECONDS);
    const want = Buffer.from(qrSignature(row.qr_token, row.id, step));
    const got = Buffer.from(m[3]);
    if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) throw new HttpError(404, 'This QR is not a valid Everjoy slip. Do not hand over clothes.');
    if (Math.abs(step - now) > 4) throw new HttpError(409, 'This slip QR is from another time: a screenshot, or the phone clock is wrong. Ask the student to open the slip again (with automatic time on), or check their ID card and use the card no.');
    return { id: row.id, via: 'QR' as const };
  }
  if (raw.startsWith('EJ:')) {
    // The old fixed QR could be screenshotted and shared, so it is no longer accepted.
    throw new HttpError(409, 'This is an old-style slip QR. Ask the student to update the app or reload the website and open the slip again, or check their ID card and use the card no.');
  }
  // Typed with or without signs, spaces and leading zeros: "ej 1042", "a-0012", "inv 26 27 7".
  const key = codeKey(raw);
  if (!key) throw new HttpError(404, `No open basket card or order found for “${raw}”.`);
  const s = await getSettings();
  // An order no.: exactly, or (only digits typed) the number part in today's style or the old EJ- style.
  type Hit = { id: number; order_no: string; tag_no: string | null };
  const byKeys = (keys: string[]) => db.all<Hit>(`SELECT id, order_no, tag_no FROM orders WHERE order_key IN (${keys.map(() => '?').join(',')}) ORDER BY id DESC LIMIT 5`, keys);
  let orders = await byKeys([key]);
  if (!orders.length && /^\d+$/.test(key)) orders = await byKeys(orderKeys(s.order_no_format, raw));
  // A basket card on an order that hasn't been collected yet (one card is on one open basket at most).
  // Only the number typed: the card with that number in any series (A256, BLUE-256…).
  const cardKeys = [...new Set([key, ...(/^\d{1,9}$/.test(key) ? s.card_series.filter(x => +key >= x.from && +key <= x.to).map(x => codeKey(formatCard(x, +key))) : [])])];
  const cardHits = await db.all<Hit>(`SELECT id, order_no, tag_no FROM (${openBasketCards}) AS cards WHERE tag_key IN (${cardKeys.map(() => '?').join(',')})`, cardKeys);
  if (cardHits.length > 1) throw new HttpError(409, `More than one basket has a card with this no.: ${cardHits.map(h => `${h.tag_no} on ${h.order_no}`).join(', ')}. Type the full card no.`);
  const c = cardHits[0];
  const o = orders[0];
  if (orders.length > 1) throw new HttpError(409, `More than one order matches “${raw}”: ${orders.map(x => x.order_no).join(', ')}. Type the full order no.`);
  if (c && o && c.id !== o.id) throw new HttpError(409, `Card ${c.tag_no} is on ${c.order_no}, and there is also an order ${o.order_no}. Type the full order no. for the order, or check the card.`);
  if (c) return { id: c.id, via: 'CARD' as const, matched_card: c.tag_no };
  if (o) return { id: o.id, via: 'NUMBER' as const };
  const card = matchSeries(s.card_series, raw);
  if (card) throw new HttpError(404, `No basket is waiting on card ${card}.`);
  throw new HttpError(404, `No open basket card or order found for “${raw}”.`);
}

const STUDENT_COLS = `u.id, u.name, u.mobile, u.login_id, u.active, u.created_at, u.must_change_password,
  st.id_card_no, st.hostel_id, h.name AS hostel_name, st.room_no, st.status, st.review_note, st.reviewed_at, rv.name AS reviewed_by_name,
  st.kind, st.valid_until, st.valid_from, st.claimable, st.claimed_at, st.pending_hostel_id, ph.name AS pending_hostel_name, st.pending_room_no, st.change_requested_at,
  u.photo, st.email, st.email_verified_at, st.left_at, st.complete_profile,
  st.photo_review, st.photo_reason, st.photo_reviewed_at, pr.name AS photo_reviewer`;
const STUDENT_FILTER_FROM = `FROM users u JOIN students st ON st.user_id = u.id AND st.kind!='WALKIN' JOIN hostels h ON h.id = st.hostel_id`;
const STUDENT_FROM = `${STUDENT_FILTER_FROM} LEFT JOIN users rv ON rv.id = st.reviewed_by LEFT JOIN users pr ON pr.id=st.photo_reviewed_by
  LEFT JOIN hostels ph ON ph.id = st.pending_hostel_id`;

export async function studentProfile(id: number) {
  const s = await db.get<Record<string, unknown> & { id: number; status: string; hostel_id: number; name: string; id_card_no: string }>(
    `SELECT ${STUDENT_COLS} ${STUDENT_FROM} WHERE u.id = ?`, [id]);
  if (!s) throw new HttpError(404, 'Student not found.');
  return s;
}

type StudentFilters = { q?: string; status?: string; hostelId?: number; plan?: 'EXPIRED' | 'VALID' | 'UPCOMING' | 'WALKIN' | ''; columns?:string };
export const MAX_STUDENT_DELETION = 5000;

function studentWhere(f: StudentFilters) {
  const where: string[] = [];
  const p: unknown[] = [];
  // Students who left the hostel are hidden unless asked for ("Left hostel").
  if (f.status === 'LEFT') where.push('st.left_at IS NOT NULL');
  else {
    where.push('st.left_at IS NULL');
    if (f.status === 'ROOM_CHANGES') where.push('st.pending_hostel_id IS NOT NULL');
    else if (f.status === 'UNCLAIMED') where.push("u.active = 1 AND st.status = 'ACTIVE' AND st.claimable = 1 AND st.claimed_at IS NULL");
    else if (f.status) { where.push('st.status = ?'); p.push(f.status); }
  }
  if (f.plan === 'WALKIN') where.push("st.kind = 'WALKIN'");
  else if (f.plan === 'EXPIRED') { where.push("st.kind = 'HOSTELER' AND st.valid_until IS NOT NULL AND st.valid_until < ?"); p.push(dayKey()); }
  else if (f.plan === 'VALID') { where.push("st.kind = 'HOSTELER' AND (st.valid_from IS NULL OR st.valid_from <= ?) AND (st.valid_until IS NULL OR st.valid_until >= ?)"); p.push(dayKey(), dayKey()); }
  else if (f.plan === 'UPCOMING') { where.push("st.kind = 'HOSTELER' AND st.valid_from IS NOT NULL AND st.valid_from > ?"); p.push(dayKey()); }
  if (f.hostelId) { where.push('st.hostel_id = ?'); p.push(f.hostelId); }
  if (f.q) {
    const q = f.q.trim();
    const like = likeContains(q);
    where.push("(LOWER(st.id_card_no) LIKE LOWER(?) ESCAPE '\\' OR LOWER(u.name) LIKE LOWER(?) ESCAPE '\\' OR LOWER(u.mobile) LIKE LOWER(?) ESCAPE '\\' OR st.room_no = ? OR LOWER(h.name) LIKE LOWER(?) ESCAPE '\\' OR CAST(h.id AS TEXT) = ?)");
    p.push(like, like, like, q, like, q);
  }
  return { sql: `WHERE ${where.join(' AND ')}`, p };
}

const studentGridColumns = {
  name:'LOWER(name)',card:'id_card_no',mobile:'mobile',joined:'created_at',room:'room_no',hostel:'hostel_name',
  'account-created':'CASE WHEN claimable=1 AND claimed_at IS NULL THEN NULL ELSE COALESCE(claimed_at,created_at) END',
  plan:"COALESCE(valid_from,'') || ' ' || COALESCE(valid_until,'')",
  month:'month_orders',open:'open_orders',status:"CASE WHEN left_at IS NOT NULL THEN 'Left hostel' WHEN status='ACTIVE' THEN 'Approved' WHEN status='PENDING' THEN 'Waiting' WHEN status='SUSPENDED' THEN 'On hold' ELSE status END",
  email:'LOWER(email)','plan-start':'valid_from','plan-end':'valid_until', 'month-kg':'month_kg','left-at':'left_at',
  'pending-room':'pending_room_no','pending-hostel':'pending_hostel_name','photo-review':'photo_review',
  'email-verified':'email_verified_at','review-note':'review_note',
};

function studentGridSource(f:StudentFilters){
  const {sql,p}=studentWhere(f);
  const month=dayKey().slice(0,7);
  return {
    sql:`SELECT ${STUDENT_COLS},
      (SELECT COUNT(*) FROM orders o WHERE o.student_id=u.id AND o.month_key=? AND o.status!='CANCELLED') AS month_orders,
      (SELECT COALESCE(SUM(o.weight_kg),0) FROM orders o WHERE o.student_id=u.id AND o.month_key=? AND o.status!='CANCELLED') AS month_kg,
      (SELECT COUNT(*) FROM orders o WHERE o.student_id=u.id AND o.status IN ('RECEIVED','WASHING','READY')) AS open_orders,
      CASE WHEN st.claimable=1 AND st.claimed_at IS NULL AND st.left_at IS NULL AND st.status='ACTIVE' AND u.active=1 THEN 1 ELSE 0 END AS can_issue
      ${STUDENT_FROM} ${sql}`,
    params:[month,month,...p],
  };
}

export async function matchingStudentSelection(f: StudentFilters) {
  const { sql, p } = studentWhere(f);
  const search=f.columns?columnQuery(f.columns,studentGridColumns):undefined;
  const source=search?studentGridSource(f):undefined;
  const rows=source&&search?await db.all<{id:number;can_issue:number}>(
    `SELECT id,can_issue FROM (${source.sql}) matching ${search.where} ORDER BY id LIMIT ${MAX_STUDENT_DELETION+1}`,
    [...source.params,...search.params],
  ):await db.all<{ id: number; can_issue: number }>(`SELECT u.id,
    CASE WHEN st.claimable = 1 AND st.claimed_at IS NULL AND st.left_at IS NULL AND st.status = 'ACTIVE' AND u.active = 1 THEN 1 ELSE 0 END AS can_issue
    ${STUDENT_FILTER_FROM} ${sql} ORDER BY u.id LIMIT ${MAX_STUDENT_DELETION + 1}`, p);
  if (rows.length > MAX_STUDENT_DELETION) throw new HttpError(409, 'Use the filters to select up to 5,000 students at a time.');
  return { ids: rows.map(r => r.id), eligibleIds: rows.filter(r => r.can_issue).map(r => r.id) };
}

export async function listStudents(f: StudentFilters & { limit?: number; offset?: number }) {
  const { sql, p } = studentWhere(f);
  const month = dayKey().slice(0, 7);
  const limit = Math.min(Math.max(Math.trunc(Number(f.limit)) || 50, 1), 1000);
  const offset = Math.max(Math.trunc(Number(f.offset)) || 0, 0);
  if(f.columns){
    const source=studentGridSource(f);
    return tablePage(source.sql,source.params,f.columns,studentGridColumns,"CASE status WHEN 'PENDING' THEN 0 ELSE 1 END, created_at DESC, id DESC",limit,offset);
  }
  // Count orders only for students on this page, even when using a deep offset.
  const rows = await db.all(`WITH student_page AS (
      SELECT ${STUDENT_COLS} ${STUDENT_FROM} ${sql}
      ORDER BY CASE st.status WHEN 'PENDING' THEN 0 ELSE 1 END, u.created_at DESC, u.id DESC
      LIMIT ${limit} OFFSET ${offset}
    ), page_usage AS (
      SELECT o.student_id,
        COUNT(*) FILTER (WHERE o.month_key = ? AND o.status != 'CANCELLED') AS month_orders,
        SUM(o.weight_kg) FILTER (WHERE o.month_key = ? AND o.status != 'CANCELLED') AS month_kg,
        COUNT(*) FILTER (WHERE o.status IN ('RECEIVED','WASHING','READY')) AS open_orders
      FROM orders o JOIN student_page sp ON sp.id = o.student_id
      GROUP BY o.student_id
    )
    SELECT sp.*, COALESCE(pu.month_orders,0) AS month_orders, COALESCE(pu.month_kg,0) AS month_kg,
      COALESCE(pu.open_orders,0) AS open_orders
    FROM student_page sp LEFT JOIN page_usage pu ON pu.student_id = sp.id
    ORDER BY CASE sp.status WHEN 'PENDING' THEN 0 ELSE 1 END, sp.created_at DESC, sp.id DESC`,
    [...p, month, month]);
  const total = (await db.get<{ c: number }>(`SELECT COUNT(*) AS c ${STUDENT_FILTER_FROM} ${sql}`, p))!.c;
  return { rows, total };
}

export async function announcementsFor(hostelId: number | null) {
  const today = dayKey();
  const p: unknown[] = [today];
  if (hostelId !== null) p.push(hostelId);
  return db.all(`SELECT a.id, a.title, a.body, a.created_at, a.expires_on, a.hostel_id, h.name AS hostel_name, u.name AS created_by_name
    FROM announcements a LEFT JOIN hostels h ON h.id = a.hostel_id LEFT JOIN users u ON u.id = a.created_by
    WHERE a.active = 1 AND (a.expires_on IS NULL OR a.expires_on >= ?) ${hostelId === null ? '' : 'AND (a.hostel_id IS NULL OR a.hostel_id = ?)'}
    ORDER BY a.id DESC LIMIT 20`, p);
}

export async function complaintDetail(id: number) {
  const c = await db.get<Record<string, unknown> & { student_id: number; status: string }>(`SELECT c.*, o.order_no, u.name AS student_name, st.id_card_no, h.name AS hostel_name, st.room_no, u.mobile
    FROM complaints c JOIN users u ON u.id = c.student_id LEFT JOIN students st ON st.user_id = c.student_id LEFT JOIN hostels h ON h.id = st.hostel_id
    LEFT JOIN orders o ON o.id = c.order_id WHERE c.id = ?`, [id]);
  if (!c) throw new HttpError(404, 'Complaint not found.');
  const updates = await db.all(`SELECT cu.status, cu.message, cu.at, u.name AS by_name, u.role AS by_role FROM complaint_updates cu LEFT JOIN users u ON u.id = cu.by_user WHERE cu.complaint_id = ? ORDER BY cu.id`, [id]);
  return { ...c, updates };
}

export async function listComplaints(f: { studentId?: number; status?: string; q?: string; category?: string; limit?: number; offset?: number; columns?:string }) {
  const where: string[] = [];
  const p: unknown[] = [];
  if (f.studentId) { where.push('c.student_id = ?'); p.push(f.studentId); }
  if (f.status === 'OPEN') where.push(`c.status IN ('OPEN','IN_PROGRESS')`);
  else if (f.status === 'NEW') where.push(`c.status = 'OPEN'`);
  else if (f.status) { where.push('c.status = ?'); p.push(f.status); }
  if (f.category) { where.push('c.category = ?'); p.push(f.category); }
  if (f.q?.trim()) {
    const like = likeContains(f.q.trim());
    where.push(`(LOWER(u.name) LIKE LOWER(?) ESCAPE '\\' OR LOWER(st.id_card_no) LIKE LOWER(?) ESCAPE '\\' OR LOWER(c.description) LIKE LOWER(?) ESCAPE '\\'
      OR LOWER(o.order_no) LIKE LOWER(?) ESCAPE '\\' OR st.room_no = ?)`);
    p.push(like, like, like, like, f.q.trim());
  }
  const limit = Math.min(Math.max(Math.trunc(Number(f.limit)) || 200, 1), 1000);
  const offset = Math.max(Math.trunc(Number(f.offset)) || 0, 0);
  const from = `FROM complaints c JOIN users u ON u.id = c.student_id LEFT JOIN students st ON st.user_id = c.student_id LEFT JOIN hostels h ON h.id = st.hostel_id
    LEFT JOIN orders o ON o.id = c.order_id ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`;
  const source=`SELECT c.id, c.category, c.description, c.status, c.photo, c.created_at, c.updated_at, o.order_no, c.order_id,
    u.name AS student_name, st.id_card_no, st.room_no, h.name AS hostel_name,
    (SELECT message FROM complaint_updates cu WHERE cu.complaint_id = c.id AND cu.message IS NOT NULL ORDER BY cu.id DESC LIMIT 1) AS last_message
    ${from}`;
  if(f.columns){
    const page=await tablePage(source,p,f.columns,{
      '0':'created_at','1':'LOWER(student_name)','2':"COALESCE(hostel_name,'') || ' ' || COALESCE(room_no,'')",
      '3':'order_no','4':'category','5':'description','6':'status','7':'last_message','8':'updated_at',
    },"CASE status WHEN 'RESOLVED' THEN 1 ELSE 0 END, updated_at DESC, id DESC",limit,offset);
    return Object.assign(page.rows,{total:page.total});
  }
  return db.all(`${source} ORDER BY CASE c.status WHEN 'RESOLVED' THEN 1 ELSE 0 END, c.updated_at DESC LIMIT ${limit} OFFSET ${offset}`,p)
    .then(async rows => Object.assign(rows, { total: Number((await db.get<{ c: number }>(`SELECT COUNT(*) AS c ${from}`, p))?.c ?? 0) }));
}

// Each order contributes at most one exception, even if several rules apply.
export function inboxSources(now: string) {
  const queues = [
    { filter:{ status:'DISPUTED' }, reason:'Disputed drop-off' },
    { filter:{ status:'AGED_UNSIGNED' }, reason:'Unconfirmed over 12 hours' },
    { filter:{ status:'LATE' }, reason:'Past promised time' },
    { filter:{ status:'AGED_READY' }, reason:'Ready over 3 days' },
    { filter:{ payment:'DUE' }, reason:'Payment due' },
  ].map(({filter,reason}) => ({ ...orderWhere(filter, now),reason }));
  const cases = queues.map(({ sql }) => 'WHEN (' + sql.slice(6) + ') THEN CAST(? AS TEXT)').join(' ');
  return {
    sql: `SELECT id,'ORDER' AS kind,label,created_at,reason,CASE WHEN reason IS NULL THEN 0 ELSE 1 END AS open
      FROM (SELECT o.id,o.order_no AS label,o.received_at AS created_at,CASE ${cases} END AS reason FROM orders o) with_reason
      UNION ALL
      SELECT c.id,'COMPLAINT',c.category,c.created_at,NULL,CASE WHEN c.status!='RESOLVED' THEN 1 ELSE 0 END
      FROM complaints c
      UNION ALL
      SELECT s.user_id,'STUDENT',u.name,u.created_at,NULL,CASE WHEN s.status='PENDING' AND s.kind!='WALKIN' AND s.left_at IS NULL AND u.active=1 THEN 1 ELSE 0 END
      FROM students s JOIN users u ON u.id=s.user_id`,
    params: queues.flatMap(queue => [...queue.p,queue.reason]),
  };
}

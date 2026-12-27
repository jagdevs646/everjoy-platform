import {assertEditable,scopedSign,chooseSlips,requestBasketSelection} from '../slips.js';
import {tableParameter} from '../table-page.js';
import { staffDashboard } from '../staff-dashboard.js';
import {photoDecision,resetPhotoReview,reviewPhoto} from '../photo-review.js';
import { removeFile } from '../file-records.js';
import { dropoffOffice, laundryOffices } from '../campus-laundries.js';
import { currentWorkspace, workspaceId } from '../workspace-context.js';
import { issueCustomerClaim } from '../customer-accounts.js';
import crypto from 'node:crypto';
import { Router } from 'express';
import { invoiceCards } from '../invoices.js';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { db, insertId, logActivity, notify } from '../db.js';
import { has } from '../access.js';
import { AuthedRequest, requireRole } from '../auth.js';
import { addEvent, cancelOrder, cardInUse, checkHandover, checkCard, isUniqueError, nextFreeCard, correctOrder, createOrder, deliverOrder, getOrderRow, getService, getSettings, listServices, monthUsage, orderInput, planStatus, quote, recordPayment, setStatus, studentCooldownUntil } from '../rules.js';
import { photoUpload, savePhoto } from '../files.js';
import { checkStudentEmail } from '../otp.js';
import { COMPLAINT_CATEGORIES } from './student.js';
import { checkRequestCode, isConfirmed, openRequest, orderForSign, recordSignoff, statementFor, type Origin, type Proof } from '../signoff.js';
import { announcementsFor, complaintDetail, findOrderByCode, listComplaints, listOrders, listStudents, matchingStudentSelection, orderDetail, studentProfile } from '../queries.js';
import { addDays, awaitingSql, codeKey, dayKey, handle, HttpError, MAX_ID, nowIso, parse, startOfLocalDayIso, zDate, zId, zText } from '../util.js';
import { normaliseLogin, zIdCard, zMobile, zRoom } from './public.js';

import { campusInvoices } from '../campus-invoices.js';

export const router = Router();
router.use('/ops', requireRole('STAFF', 'ADMIN'));
router.use('/ops/campus', campusInvoices);

const actor = (req: unknown) => (req as AuthedRequest).user;
const isAdmin = (req: unknown) => actor(req).role === 'ADMIN';

/** Readable temporary password, e.g. "wash-4821". Shown once to staff, who tells the student. */
/** Easy to read out at the counter, hard to guess: e.g. "fold-K7QM-4821" (about 40 bits). No 0/O or 1/I/L. */
export function tempPassword() {
  const letters = 'ABCDEFGHJKMNPQRSTUVWXYZ';
  const code = Array.from({ length: 4 }, () => letters[crypto.randomInt(letters.length)]).join('');
  return `${['wash', 'fold', 'iron', 'fresh', 'clean', 'soap'][crypto.randomInt(6)]}-${code}-${crypto.randomInt(1000, 10000)}`;
}
/** A temporary password works for 7 days; after that the counter gives a new one. */
export const tempPasswordExpiry = () => new Date(Date.now() + 7 * 86400_000).toISOString();

router.get('/ops/order-dashboard', handle(async (req,res) => {
  const user = actor(req);
  if (!has(user,'orders') || !has(user,'view') || user.employee?.role_name==='DELIVERY_STAFF')
    throw new HttpError(403,'You do not have access to the order dashboard.');
  res.json({ rows:await staffDashboard(user) });
}));

router.get('/ops/summary', handle(async (_req, res) => {
  const today = dayKey();
  const one = async (sql: string, ...p: unknown[]) => (await db.get<{ c: number }>(sql, p))!.c;
  // Independent reads: run them side by side.
  const [
    received, kg, clothes, delivered, collected,
    openReceived, washing, ready, late,
    pendingStudents, openComplaints, dues, settings, announcements, roomChanges, services, unconfirmed, offices,
  ] = await Promise.all([
    one(`SELECT COUNT(*) AS c FROM orders WHERE day_key = ? AND status != 'CANCELLED' AND NOT ${awaitingSql()}`, today),
    one(`SELECT COALESCE(ROUND(CAST(SUM(weight_kg) AS NUMERIC), 1), 0) AS c FROM orders WHERE day_key = ? AND status != 'CANCELLED' AND NOT ${awaitingSql()}`, today),
    one(`SELECT COALESCE(SUM(clothes_count),0) AS c FROM orders WHERE day_key = ? AND status != 'CANCELLED' AND NOT ${awaitingSql()}`, today),
    one(`SELECT COUNT(*) AS c FROM orders WHERE status = 'DELIVERED' AND delivered_at >= ?`, startOfLocalDayIso()),
    one(`SELECT COALESCE(SUM(amount),0) AS c FROM orders WHERE payment_status = 'PAID' AND paid_at >= ?`, startOfLocalDayIso()),
    one(`SELECT COUNT(*) AS c FROM orders WHERE status = 'RECEIVED'`),
    one(`SELECT COUNT(*) AS c FROM orders WHERE status = 'WASHING'`),
    one(`SELECT COUNT(*) AS c FROM orders WHERE status = 'READY'`),
    one(`SELECT COUNT(*) AS c FROM orders WHERE status IN ('RECEIVED','WASHING') AND expected_at < ?`, nowIso()),
    one(`SELECT COUNT(*) AS c FROM students WHERE status = 'PENDING'`),
    one(`SELECT COUNT(*) AS c FROM complaints WHERE status != 'RESOLVED'`),
    one(`SELECT COALESCE(SUM(amount),0) AS c FROM orders WHERE payment_status = 'DUE' AND status != 'CANCELLED'`),
    pickSettings(),
    announcementsFor(null),
    one(`SELECT COUNT(*) AS c FROM students WHERE pending_hostel_id IS NOT NULL`),
    listServices(),
    one(`SELECT COUNT(*) AS c FROM orders WHERE ${awaitingSql()}`),
    laundryOffices(),
  ]);
  const preferred=offices.length>1 ? await db.get<{id:number}>(`SELECT laundry_office_id AS id FROM orders
    WHERE workspace_id=? AND received_by=? AND day_key>=? AND laundry_office_id IS NOT NULL
      AND deleted_at IS NULL AND status!='CANCELLED'
    GROUP BY laundry_office_id ORDER BY COUNT(DISTINCT day_key) DESC, COUNT(*) DESC, MAX(received_at) DESC LIMIT 1`,
    [workspaceId(),actor(_req).id,addDays(today,-29)]) : null;
  res.json({
    office_session:crypto.createHash('sha256').update('office:'+(_req as AuthedRequest).sessionKey).digest('hex').slice(0,20),
    preferred_office:preferred?.id,
    today: { received, kg, clothes, delivered, collected },
    open: { received: openReceived, washing, ready, late, unconfirmed },
    pending_students: pendingStudents,
    room_changes: roomChanges,
    services,
    laundry_offices: offices,
    open_complaints: openComplaints,
    dues,
    settings,
    announcements: announcements.slice(0, 2),
  });
}));

async function pickSettings() {
  const s = await getSettings();
  return {
    max_kg_per_order: s.max_kg_per_order, express_enabled: s.express_enabled, express_fee: s.express_fee, pay_before_pickup: s.pay_before_pickup,
    monthly_kg_limit: s.monthly_kg_limit, monthly_order_limit: s.monthly_order_limit, max_active_orders: s.max_active_orders,
    allow_paid_extra: s.allow_paid_extra, extra_rate_per_kg: s.extra_rate_per_kg,
    upi_id: s.upi_id, upi_name: s.upi_name, has_upi_qr: !!s.upi_qr_file,
    sign_dropoff: s.sign_dropoff, sign_pickup: s.sign_pickup,
    card_required: s.card_required, card_series: s.card_series, semester_start: s.semester_start, semester_end: s.semester_end,
    dropoff_from: s.dropoff_from, dropoff_to: s.dropoff_to, pickup_from: s.pickup_from, pickup_to: s.pickup_to, auto_status: s.auto_status,
  };
}

/* ---------------------------------------------------------------- students */

router.get('/ops/students', handle(async (req, res) => {
  const q = parse(z.object({ q: z.string().optional(), status: z.enum(['PENDING', 'ACTIVE', 'REJECTED', 'SUSPENDED', 'LEFT', 'UNCLAIMED', 'ROOM_CHANGES']).optional().or(z.literal('')), hostelId: z.coerce.number().int().positive().max(MAX_ID).optional(), plan: z.enum(['EXPIRED', 'VALID', 'UPCOMING', 'WALKIN', '']).optional(), limit: z.coerce.number().int().optional(), offset: z.coerce.number().int().min(0).optional(), selection: z.enum(['REMOVED', 'MATCHING']).optional(), columns:tableParameter }), req.query);
  if (q.selection) {
    if (actor(req).role !== 'ADMIN' || currentWorkspace().kind !== 'CAMPUS') throw new HttpError(403, 'Only a campus admin can select students across pages.');
    return res.json(await matchingStudentSelection({ ...q, status: q.selection === 'REMOVED' ? 'LEFT' : q.status }));
  }
  if (actor(req).role === 'STAFF' && !q.q?.trim() && !q.hostelId && q.status !== 'PENDING') {
    return res.json({rows:[], total:0});
  }
  res.json(await listStudents({ ...q, status: q.status || undefined }));
}));

/** Counter lookup: exact ID card match (typed, USB scanner, or the student's own ID QR) plus fuzzy suggestions. */
router.get('/ops/students/lookup', handle(async (req, res) => {
  const raw = String(req.query.code || '').trim();
  if (!raw) throw new HttpError(400, 'Enter or scan an ID card no.');
  const code = normaliseLogin(raw.replace(/^EJS:/i, ''));
  const hit = await db.get<{ user_id: number; hostel_id: number }>("SELECT user_id, hostel_id FROM students WHERE id_card_no = ? AND kind != 'WALKIN'", [code]);
  if (hit) {
    await dropoffOffice(hit.hostel_id, parse(zId.optional(), req.query.laundryOfficeId));
    return res.json({ student: await counterCard(hit.user_id), suggestions: [] });
  }
  res.json({ student: null, suggestions: raw.length >= 2 ? (await listStudents({ q: raw, limit: 8 })).rows : [] });
}));

// Bind the decision to the same profile snapshot the counter displays.
function registrationFingerprint(s: Awaited<ReturnType<typeof studentProfile>>) {
  return crypto.createHash('sha256').update(JSON.stringify([
    workspaceId(), s.id, s.name, s.id_card_no, s.hostel_id, s.room_no, s.mobile, s.photo, s.reviewed_at,
  ])).digest('hex');
}

async function counterCard(id: number) {
  const open = await db.all(`SELECT id, order_no, status, clothes_count, weight_kg, amount, payment_status, received_at, expected_at, service_name, tag_no, basket_cards FROM orders WHERE student_id = ? AND status IN ('RECEIVED','WASHING','READY') ORDER BY id`, [id]);
  const profile = await studentProfile(id);
  const usage = await monthUsage(id);
  const until = profile.active && profile.status === 'ACTIVE' ? await studentCooldownUntil(id, await getSettings()) : null;
  const cooldown = until ? { until, timezone: currentWorkspace().timezone } : null;
  return { ...profile, registration_fingerprint: profile.status === 'PENDING' ? registrationFingerprint(profile) : null,
    cooldown, plan: planStatus({ kind: String(profile.kind), valid_until: (profile.valid_until as string | null) ?? null, valid_from: (profile.valid_from as string | null) ?? null }), usage, open };
}

router.get('/ops/students/semester-plans',handle(async(_req,res)=>{
  res.json({rows:(await getSettings()).semester_plans});
}));

router.get('/ops/students/:id', handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  if (req.query.dropoff === '1') {
    const student = await studentProfile(id);
    await dropoffOffice(student.hostel_id, parse(zId.optional(), req.query.laundryOfficeId));
  }
  const card = await counterCard(id);
  const orders = (await listOrders({ studentId: id, limit: 50 })).rows;
  res.json({ ...card, orders });
}));

router.patch('/ops/students/:id', handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  const before = await studentProfile(id);
  const b = parse(z.object({
    name: zText(2, 80), idCardNo: zIdCard, mobile: zMobile, hostelId: z.coerce.number().int().positive().max(MAX_ID), roomNo: zRoom,
    validFrom: z.union([z.literal(''), z.null(), zDate]).optional(),
    validUntil: z.union([z.literal(''), z.null(), zDate]).optional(),
    email: z.union([z.literal(''), z.string().trim().toLowerCase().max(120).email('Enter a valid email')]).optional(),
  }), req.body);
  if (b.validFrom && b.validUntil && b.validFrom > b.validUntil) throw new HttpError(400, 'The plan start must be before its end.');
  const emailChanged = b.email !== undefined && (b.email || null) !== (((before.email as string | null) ?? null)?.toLowerCase() ?? null);
  if (emailChanged && b.email) {
    await checkStudentEmail(b.email);
    if (await db.get('SELECT 1 AS ok FROM students WHERE lower(email) = ? AND user_id != ?', [b.email, id])) throw new HttpError(409, 'This email is already used by another account.');
  }
  if (!(await db.get('SELECT 1 FROM hostels WHERE id = ?', [b.hostelId]))) throw new HttpError(400, 'Choose a hostel.');
  if (b.idCardNo !== before.id_card_no && (await db.get("SELECT 1 FROM users WHERE role = 'STUDENT' AND login_id = ? AND id != ?", [b.idCardNo, id]))) throw new HttpError(409, 'Another account already uses that ID card no.');
  await db.tx(async () => {
    await db.lockRow('users', id);
    await db.run(`UPDATE users SET name = ?, mobile = ?, login_id = ? WHERE id IN (SELECT id FROM users) AND (id = ?)`, [b.name, b.mobile, b.idCardNo, id]);
    await db.run(`UPDATE students SET id_card_no = ?, hostel_id = ?, room_no = ? WHERE workspace_id = ${workspaceId()} AND (user_id = ?)`, [b.idCardNo, b.hostelId, b.roomNo, id]);
    if (b.validUntil !== undefined) await db.run(`UPDATE students SET valid_until = ? WHERE workspace_id = ${workspaceId()} AND (user_id = ?)`, [b.validUntil || null, id]);
    if (b.validFrom !== undefined) await db.run(`UPDATE students SET valid_from = ? WHERE workspace_id = ${workspaceId()} AND (user_id = ?)`, [b.validFrom || null, id]);
    // A new email must be confirmed again with a code; the old trusted devices are signed out.
    if (emailChanged) {
      await db.run(`UPDATE students SET email = ?, email_verified_at = NULL WHERE workspace_id = ${workspaceId()} AND (user_id = ?)`, [b.email || null, id]);
      await db.run(`UPDATE users SET token_version = token_version + 1 WHERE id IN (SELECT id FROM users) AND (id = ?)`, [id]);
    }
    // Staff set the hostel/room themselves: a change the student asked for earlier no longer applies.
    if (b.hostelId !== Number(before.hostel_id) || b.roomNo !== before.room_no) {
      await db.run(`UPDATE students SET pending_hostel_id = NULL, pending_room_no = NULL, change_requested_at = NULL WHERE workspace_id = ${workspaceId()} AND (user_id = ?)`, [id]);
    }
    await logActivity(actor(req).id, 'STUDENT_EDITED', 'student', b.idCardNo, `${before.name}/${before.id_card_no} → ${b.name}/${b.idCardNo}, room ${b.roomNo}${b.validUntil !== undefined ? `, plan till ${b.validUntil || 'no end'}` : ''}`);
  });
  res.json(await counterCard(id));
}));

router.post('/ops/students/:id/photo/review',handle(async(req,res)=>{
  const id=parse(zId,req.params.id);
  await reviewPhoto(id,actor(req).id,parse(photoDecision,req.body));
  res.json(await counterCard(id));
}));

router.post('/ops/students/:id/review', handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  const b = parse(z.object({
    decision: z.enum(['APPROVE', 'REJECT']),
    registrationFingerprint: z.string().regex(/^[0-9a-f]{64}$/, 'Reload the student details before reviewing this registration.'),
    note: z.string().trim().max(200).default(''),
  }), req.body);
  await db.tx(async () => {
    await db.lockRow('users', id);   // two counters can't review the same registration at once
    const s = await studentProfile(id);
    if (s.status !== 'PENDING') throw new HttpError(409, `${s.name} is already ${s.status.toLowerCase()}.`);
    if (b.registrationFingerprint !== registrationFingerprint(s)) {
      throw new HttpError(409, 'Registration details changed. Reopen the student details and check them again.');
    }
    if (b.decision === 'REJECT' && !b.note) throw new HttpError(400, 'Tell the student why (e.g. “ID no. does not match portal”).');
    const status = b.decision === 'APPROVE' ? 'ACTIVE' : 'REJECTED';
    await db.run(`UPDATE students SET status = ?, review_note = ?, reviewed_by = ?, reviewed_at = ? WHERE workspace_id = ${workspaceId()} AND (user_id = ?)`, [status, b.note || null, actor(req).id, nowIso(), id]);
    // Approved hostelers get the current semester's plan end date, if the admin has set one.
    const { semester_start: semesterStart, semester_end: semesterEnd } = await getSettings();
    if (status === 'ACTIVE' && semesterEnd && !s.valid_until) await db.run(`UPDATE students SET valid_from = ?, valid_until = ? WHERE workspace_id = ${workspaceId()} AND (user_id = ?)`, [semesterStart || null, semesterEnd, id]);
    await notify(id, status === 'ACTIVE' ? 'Registration approved 🎉' : 'Registration needs a fix', status === 'ACTIVE' ? 'You can now give laundry at the counter. Your digital slips will appear here.' : `Reason: ${b.note}. Update your details in Profile and resubmit.`);
    await logActivity(actor(req).id, status === 'ACTIVE' ? 'STUDENT_APPROVED' : 'STUDENT_REJECTED', 'student', s.id_card_no, b.note);
  });
  res.json(await counterCard(id));
}));

router.post('/ops/students/:id/status', requireRole('ADMIN'), handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  const b = parse(z.object({ status: z.enum(['ACTIVE', 'SUSPENDED']), note: z.string().trim().max(200).default('') }), req.body);
  await db.tx(async () => {
    await db.lockRow('users', id);
    const s = await studentProfile(id);
    if (s.status === 'PENDING') throw new HttpError(409, 'Review the pending registration first.');
    await db.run(`UPDATE students SET status = ?, review_note = ?, reviewed_by = ?, reviewed_at = ? WHERE workspace_id = ${workspaceId()} AND (user_id = ?)`, [b.status, b.note || null, actor(req).id, nowIso(), id]);
    await notify(id, b.status === 'ACTIVE' ? 'Account active' : 'Account suspended', b.status === 'ACTIVE' ? 'You can use the laundry again.' : `Reason: ${b.note || 'contact the laundry office'}.`);
    await logActivity(actor(req).id, b.status === 'ACTIVE' ? 'STUDENT_REACTIVATED' : 'STUDENT_SUSPENDED', 'student', s.id_card_no, b.note);
  });
  res.json(await counterCard(id));
}));

router.post('/ops/students/:id/reset-password', handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  const s = await studentProfile(id);
  const pass = tempPassword();
  const hash = await bcrypt.hash(pass, 10);
  await db.tx(async () => {
    await db.run(`UPDATE users SET password_hash = ?, must_change_password = 1, password_expires_at = ?, token_version = token_version + 1 WHERE id IN (SELECT id FROM users) AND (id = ?)`, [hash, tempPasswordExpiry(), id]);
    // Staff checked the student in person: an imported account no longer waits to be claimed.
    await db.run(`UPDATE students SET claimable = 0, claim_hash = NULL, claim_code_box = NULL, claim_expires_at = NULL WHERE workspace_id = ${workspaceId()} AND (user_id = ?)`, [id]);
    await logActivity(actor(req).id, 'PASSWORD_RESET', 'student', s.id_card_no);
  });
  res.json({ tempPassword: pass });
}));

/* ------------------------------------------------------------ room changes */

/** Students' hostel/room changes wait here until staff check them. */
router.get('/ops/room-changes', handle(async (_req, res) => {
  res.json({ rows: await db.all(`SELECT u.id, u.name, u.mobile, st.id_card_no, st.room_no, h.name AS hostel_name,
      st.pending_room_no, ph.name AS pending_hostel_name, st.change_requested_at
    FROM students st JOIN users u ON u.id = st.user_id JOIN hostels h ON h.id = st.hostel_id
    JOIN hostels ph ON ph.id = st.pending_hostel_id
    WHERE st.pending_hostel_id IS NOT NULL ORDER BY st.change_requested_at`) });
}));

router.post('/ops/students/:id/room-change', handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  const b = parse(z.object({ decision: z.enum(['APPROVE', 'REJECT']), note: z.string().trim().max(200).default('') }), req.body);
  await db.tx(async () => {
    await db.lockRow('users', id);
    const s = await db.get<{ id_card_no: string; pending_hostel_id: number | null; pending_room_no: string | null }>(
      'SELECT id_card_no, pending_hostel_id, pending_room_no FROM students WHERE user_id = ?', [id]);
    if (!s) throw new HttpError(404, 'Student not found.');
    if (!s.pending_hostel_id) throw new HttpError(409, 'There is no room change waiting for this student.');
    if (b.decision === 'REJECT' && !b.note) throw new HttpError(400, 'Tell the student why (e.g. "Room not on the hostel list").');
    const newHostel = await db.get<{ name: string }>('SELECT name FROM hostels WHERE id = ?', [s.pending_hostel_id]);
    if (b.decision === 'APPROVE') {
      await db.run(`UPDATE students SET hostel_id = ?, room_no = ?, pending_hostel_id = NULL, pending_room_no = NULL, change_requested_at = NULL WHERE workspace_id = ${workspaceId()} AND (user_id = ?)`, [s.pending_hostel_id, s.pending_room_no, id]);
      await notify(id, 'Room change approved', `Your laundry account now shows ${newHostel?.name}, room ${s.pending_room_no}.`);
    } else {
      await db.run(`UPDATE students SET pending_hostel_id = NULL, pending_room_no = NULL, change_requested_at = NULL WHERE workspace_id = ${workspaceId()} AND (user_id = ?)`, [id]);
      await notify(id, 'Room change not approved', `Reason: ${b.note}. Your hostel and room stay as before.`);
    }
    await logActivity(actor(req).id, b.decision === 'APPROVE' ? 'ROOM_CHANGE_APPROVED' : 'ROOM_CHANGE_REJECTED', 'student', s.id_card_no,
      `${newHostel?.name}, room ${s.pending_room_no}${b.note ? `, ${b.note}` : ''}`);
  });
  res.json(await counterCard(id));
}));

/* ------------------------------------------------------------------ orders */

async function requireLegacyPricing(serviceId?: number) {
  if (currentWorkspace().kind === 'RETAIL' || (await getSettings()).gst_rate > 0 || (await getService(serviceId)).garment_rates.length) {
    throw new HttpError(426, 'Use the invoice screen on the website or rebuild the app to take this order.');
  }
}

router.post('/ops/quote', handle(async (req, res) => {
  const input = parse(orderInput, req.body);
  await requireLegacyPricing(input.serviceId);
  res.json(await quote(input));
}));

router.post('/ops/orders', handle(async (req, res) => {
  const input = parse(orderInput, req.body);
  await requireLegacyPricing(input.serviceId);
  const requestId = parse(z.string().min(8).max(64).optional(), req.body.requestId);
  const created = await createOrder(actor(req).id, input, requestId);
  // The student confirms the drop-off with the code on their phone (not walk-ins: they have no app).
  if (!created.duplicate && (await getSettings()).sign_dropoff) {
    await db.tx(async () => {
      await db.lockRow('orders', created.id);
      const o = await orderForSign(created.id);
      if (!(await isWalkIn(o.student_id))) await openRequest(o, 'DROPOFF', actor(req).id);
    });
  }
  res.status(created.duplicate ? 200 : 201).json(await orderDetail(created.id));
}));

const orderFilters = z.object({
  bySlip:z.literal('1').optional(),columns:tableParameter,
  account_tag:z.enum(['','campus','retail','walk_in']).optional(), 
  customerType:z.enum(['STUDENT','NON_STUDENT']).optional(), customerId:zId.optional(),
  status: z.string().optional(), q: z.string().optional(), from: z.string().optional(), to: z.string().optional(),
  laundryOffice: z.coerce.number().int().min(0).max(MAX_ID).optional(),
  hostel: z.string().optional(), payment: z.string().optional(), limit: z.coerce.number().int().optional(), offset: z.coerce.number().int().min(0).optional(),
});
router.get('/ops/orders', handle(async (req, res) => {
  const f = parse(orderFilters, req.query);
  const user = actor(req);
  if (f.status==='MESSAGES' && (!has(user,'people') || user.employee?.role_name==='LAUNDRY_STAFF'))
    throw new HttpError(403,'You do not have access to order messages.');
  const fields=Object.fromEntries(Object.entries(f).filter(([,v])=>v!==''&&v!==undefined));
  res.json(await listOrders({...fields,directoryFields:user.role==='ADMIN'&&has(user,'people')}));
}));

router.get('/ops/orders/:id', handle(async (req, res) => res.json(await orderDetail(parse(zId, req.params.id)))));

router.post('/ops/scan', handle(async (req, res) => {
  const code = parse(z.string().trim().min(1, 'Scan a slip QR or type the order no.'), req.body.code);
  // A unified scan can start intake only for employees who may already look up
  // and enrol an order. Preserve pickup-only behaviour for older clients.
  const intake = req.body.intake === true && has(actor(req),'create') && has(actor(req),'people');
  // A student may have several open baskets. Never silently choose one.
  if(req.body.studentLookup===true && currentWorkspace().kind==='CAMPUS' && !/^(EJ2|EJG1|EJ):/i.test(code)){
    const student=await db.get<{user_id:number}>("SELECT user_id FROM students WHERE id_card_no=? AND kind!='WALKIN'",[normaliseLogin(code.replace(/^EJS:/i,''))]);
    if(student){
      const matches=await db.all<{id:number;order_no:string;status:string}>(`SELECT id,order_no,status FROM orders
        WHERE student_id=? AND workspace_id=? AND deleted_at IS NULL AND status IN ('READY','RECEIVED','WASHING')
        ORDER BY CASE WHEN status='READY' THEN 0 ELSE 1 END, received_at`,[student.user_id,workspaceId()]);
      if(!/^EJS:/i.test(code)){
        try{
          const hit=await findOrderByCode(code);
          if(!matches.some(o=>o.id===hit.id)){
            const {id,order_no,status}=await orderDetail(hit.id);
            return res.json({matches:[...matches,{id,order_no,status}],...(intake && {intakeStudent:student.user_id})});
          }
        }catch(e){if(!(e instanceof HttpError) || e.status!==404)throw e;}
      }
      if(intake) return res.json({intakeStudent:student.user_id,...(req.body.batch===true && {studentName:(await db.get('SELECT name FROM users WHERE id=?',[student.user_id]))?.name}),matches});
      if(!matches.length)throw new HttpError(404,'No open orders for this student.');
      if(matches.length>1)return res.json({matches});
      return res.json({...await orderDetail(matches[0].id),via:'STUDENT'});
    }
  }
  if(/^EJS:/i.test(code)) throw new HttpError(404,'Student ID not found in this workspace.');
  const found = await findOrderByCode(code, req.body.garmentTags === true);
  res.json({ ...(await orderDetail(found.id)), ...found });
}));

router.post('/ops/orders/status', handle(async (req, res) => {
  const b = parse(z.object({ ids: z.array(zId).min(1).max(200), slipTags:z.array(zText(1,60).nullable()).max(200).optional(), slipTag:zText(1,60).optional(), status: z.enum(['RECEIVED', 'WASHING', 'READY']) }), req.body);
  // Back to "received" re-opens staff-only corrections and cancelling, so only the admin may do it.
  if(b.slipTags){
    if(b.slipTags.length!==b.ids.length||b.slipTag)throw new HttpError(422,'Check the selected baskets.');
    const jobs=b.ids.map((id,i)=>({id,slipTag:b.slipTags![i]??undefined})).sort((a,b)=>a.id-b.id);
    const changed=await db.tx(async()=>{
      let n=0;
      for(const job of jobs)n+=await setStatus(actor(req).id,[job.id],b.status,{allowBackToReceived:isAdmin(req),slipTag:job.slipTag});
      return n;
    });
    return res.json({changed});
  }
  res.json({ changed: await setStatus(actor(req).id, b.ids, b.status, { allowBackToReceived: isAdmin(req),slipTag:b.slipTag }) });
}));

router.post('/ops/orders/:id/pay', handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  const b = parse(z.object({ method: z.enum(['CASH', 'UPI']), ref: z.string().trim().max(60).default('') }), req.body);
  await recordPayment(actor(req).id, id, b.method, b.ref);
  res.json(await orderDetail(id));
}));

router.post('/ops/orders/:id/waive', requireRole('ADMIN'), handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  const b = parse(z.object({ reason: zText(3, 200) }), req.body);
  await recordPayment(actor(req).id, id, 'WAIVED', b.reason);
  res.json(await orderDetail(id));
}));

const origin = (req: { ip?: string; get: (h: string) => string | undefined }): Origin => ({ ip: req.ip, userAgent: req.get('user-agent') });
const zSelectedBaskets = z.array(zText(1,60)).min(1).max(50)
  .refine(tags => new Set(tags).size === tags.length, 'Choose each basket once.')
  .transform(tags => tags.sort());
const zHandover = z.object({
  slipTag:z.union([zText(1,60),zSelectedBaskets]).optional(),
  returnedCount: z.coerce.number().int().min(0, 'Count cannot be negative').max(300),
  note: z.string().trim().max(200).default(''),
  payMethod: z.enum(['CASH', 'UPI']).optional(),
  payRef: z.string().trim().max(60).default(''),
});
const zKind = z.enum(['DROPOFF', 'PICKUP']);
const isWalkIn = async (studentId: number) => (await db.get<{account_type:string}>('SELECT account_type FROM users WHERE id=?',[studentId]))?.account_type==='GUEST';

/**
 * Hand over without a code: walk-in customers (no app; staff confirm at the counter), the admin with a
 * written reason, or when the admin switched the confirmation off. Students with the app confirm with the
 * code instead (POST confirm-request, then confirm).
 */
router.post('/ops/orders/:id/deliver', handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  const b = parse(zHandover.extend({ override: z.string().trim().max(200).optional() }), req.body);
  const selection = b.slipTag;
  const me = actor(req);
  await db.tx(async () => {   // payment + handover succeed or fail together
    await db.lockRow('orders', id);
    // Count, payment and status first (what staff must fix), then the confirmation, all before taking money.
    const { s, o } = await checkHandover(id, b.returnedCount, b.note, !!b.payMethod,selection);
    let proof: Proof | undefined;
    if (b.override !== undefined) {
      if (me.role !== 'ADMIN') throw new HttpError(403, 'Only the admin can hand over without the student’s code.');
      if (b.override.length < 5) throw new HttpError(422, 'Write why the student could not confirm (at least a few words).');
      proof = { method: 'OVERRIDE', reason: b.override };
    } else if (await isWalkIn(o.student_id)) proof = { method: 'COUNTER' };
    if (s.sign_pickup && !proof) throw new HttpError(409, 'Ask the student for the code on their phone before you hand the clothes over.', { code: 'SIGN_NEEDED' });
    if (b.payMethod && o.payment_status === 'DUE') await recordPayment(me.id, id, b.payMethod, b.payRef);
    await deliverOrder(me.id, id, b.returnedCount, b.note, proof, origin(req),selection);
  });
  res.json(await orderDetail(id));
}));

/** Does the student have to confirm drop-off / pickup? (admin's choice; staff screens read it) */
/**
 * The admin alone may count a drop-off as received without the student's code (for example a lost phone),
 * with a written reason. It is recorded like any confirmation, marked as an override.
 */
router.post('/ops/orders/:id/dropoff-override', requireRole('ADMIN'), handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  const b = parse(z.object({ reason: zText(3, 200) }), req.body);
  await db.tx(async () => {
    await db.lockRow('orders', id);
    const o = await orderForSign(id);
    if (!['RECEIVED', 'WASHING', 'READY'].includes(o.status)) throw new HttpError(409, `${o.order_no} is ${o.status.toLowerCase()}.`);
    if (isConfirmed(o.dropoff_ack) || o.dropoff_ack === 'OVERRIDE') throw new HttpError(409, `The drop-off of ${o.order_no} is already confirmed.`);
    await db.run(`DELETE FROM confirm_requests WHERE workspace_id = ${workspaceId()} AND (order_id = ? AND kind = 'DROPOFF')`, [id]);
    const at = nowIso();
    await recordSignoff({ o, kind: 'DROPOFF', proof: { method: 'OVERRIDE', reason: b.reason }, staffId: actor(req).id, at, statement: statementFor('DROPOFF', o, at), origin: origin(req) });
  });
  res.json(await orderDetail(id));
}));

router.get('/ops/sign-rules', handle(async (_req, res) => { const s = await getSettings(); res.json({ sign_dropoff: s.sign_dropoff, sign_pickup: s.sign_pickup }); }));

/**
 * Ask the student to confirm with a code: the drop-off ("I gave 12 clothes…"), or the hand-over after
 * counting the clothes back ("I received 12 of 12…"; any payment is saved when the code is right).
 */
router.post('/ops/orders/:id/confirm-request', handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  const b = parse(z.object({ kind: zKind }).and(zHandover.partial()), req.body);
  const selection = b.slipTag;
  await db.tx(async () => {
    await db.lockRow('orders', id);
    const o = await orderForSign(id);
    if (!['RECEIVED', 'WASHING', 'READY'].includes(o.status)) throw new HttpError(409, `${o.order_no} is ${o.status.toLowerCase()}.`);
    if (await isWalkIn(o.student_id)) throw new HttpError(409, 'Walk-in customers have no app, so there is no code. Hand over at the counter.');
    if (b.kind === 'DROPOFF') {
      if (Array.isArray(selection)) throw new HttpError(422,'Choose one drop-off basket or all remaining baskets.');
      if (isConfirmed(o.dropoff_ack)) throw new HttpError(409, `The student already confirmed the drop-off of ${o.order_no}.`);
      await scopedSign(o,b.kind,selection);
      await openRequest(o, 'DROPOFF', actor(req).id,{slip_tag:selection});
    } else {
      const returned = b.returnedCount ?? (await scopedSign(o,b.kind,selection)).clothes_count;
      const { o: row } = await checkHandover(id, returned, b.note ?? '', !!b.payMethod,selection);
      await openRequest(o, 'PICKUP', actor(req).id, { slip_tag:typeof selection === 'string' ? selection : undefined,slip_tags:Array.isArray(selection) ? selection : undefined,returned_count: returned, note: b.note ?? '', pay_method: row.payment_status === 'DUE' ? b.payMethod ?? null : null, pay_ref: b.payRef ?? '' });
    }
  });
  res.json(await orderDetail(id));
}));

router.delete('/ops/orders/:id/confirm-request', handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  const kind = parse(zKind, req.query.kind);
  await db.tx(async () => {
    await db.lockRow('orders', id);
    await db.run(`DELETE FROM confirm_requests WHERE workspace_id = ${workspaceId()} AND (order_id = ? AND kind = ?)`, [id, kind]);
  });
  res.json(await orderDetail(id));
}));

/** Staff type the code the student reads from their phone. Right code: confirmed (and, for pickup, handed over). */
router.post('/ops/orders/:id/confirm', handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  const b = parse(z.object({ kind: zKind, slipTag:z.union([zText(1,60),zSelectedBaskets]).nullable().optional(), code: z.string().trim().regex(/^\d{6}$/, 'Type the 6-digit code from the student’s screen.') }), req.body);
  const me = actor(req);
  const error = await db.tx(async () => {
    await db.lockRow('orders', id);
    const r = await checkRequestCode(id, b.kind, b.code);
    if (r instanceof HttpError) return r;
    const selection = requestBasketSelection(r);
    const changed = Array.isArray(selection)
      ? JSON.stringify(b.slipTag) !== JSON.stringify(selection)
      : b.slipTag !== undefined && b.slipTag !== (selection ?? null);
    if(changed) throw new HttpError(409,'The requested baskets changed. Reopen this order.');
    const at = nowIso();
    if (b.kind === 'DROPOFF') {
      const o = await orderForSign(id);
      if (isConfirmed(o.dropoff_ack)) throw new HttpError(409, `The student already confirmed the drop-off of ${o.order_no}.`);
      const target=await scopedSign(o,b.kind,r.slip_tag);
      const partial=o.basket_cards? (await chooseSlips(id,b.kind,r.slip_tag)).partial:false;
      if(r.slip_tag)await db.run("UPDATE invoice_items SET slip_received=? WHERE workspace_id=? AND order_id=? AND COALESCE(tag_no,?)=?",[at,workspaceId(),id,o.tag_no,r.slip_tag]);
      await recordSignoff({ o:target,partial, kind: 'DROPOFF', proof: { method: 'CODE' }, staffId: me.id, at, statement: statementFor('DROPOFF', target, at), origin: origin(req) });
      await db.run(`DELETE FROM confirm_requests WHERE workspace_id = ${workspaceId()} AND (order_id = ? AND kind = ?)`, [id, 'DROPOFF']);
    } else {
      const returned = Number(r.returned_count);
      const note = r.note ?? '';
      if (r.pay_method) {
        const { o } = await checkHandover(id, returned, note, true,selection);
        if (o.payment_status === 'DUE' && !has(me,'billing')) throw new HttpError(403, 'You need billing permission to record this payment.');
        if (o.payment_status === 'DUE') await recordPayment(me.id, id, r.pay_method, r.pay_ref ?? '');
      }
      await deliverOrder(me.id, id, returned, note, { method: 'CODE' }, origin(req),selection);
    }
  });
  if (error) throw error;
  res.json(await orderDetail(id));
}));

router.post('/ops/orders/:id/cancel', handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  const b = parse(z.object({ reason: zText(3, 200) }), req.body);
  await db.tx(async () => {   // the status check and the cancel see the same row
    await db.lockRow('orders', id);
    const o = await getOrderRow(id);
    if (!isAdmin(req) && o.status !== 'RECEIVED') throw new HttpError(403, 'Staff can only cancel orders that have not started washing. Ask the admin.');
    await cancelOrder(actor(req).id, id, b.reason);
  });
  res.json(await orderDetail(id));
}));

router.delete('/ops/orders/:id', handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  const { reason } = parse(z.object({ reason: zText(3, 200) }), req.body);
  await cancelOrder(actor(req).id, id, reason, { deleteBeforeReady: true });
  res.json({ ok: true });
}));

router.patch('/ops/orders/:id', handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  const b = parse(z.object({ weightKg: z.coerce.number().min(0).max(50), clothesCount: z.coerce.number().int().min(1).max(300), reason: zText(3, 200) }), req.body);
  await db.tx(async () => {   // the status check and the correction see the same row
    await db.lockRow('orders', id);
    const o = await getOrderRow(id);
    if (!isAdmin(req) && o.status !== 'RECEIVED') throw new HttpError(403, 'Staff can only correct orders that have not started washing. Ask the admin.');
    await correctOrder(actor(req).id, id, b.weightKg, b.clothesCount, b.reason);
  });
  res.json(await orderDetail(id));
}));

/** The card series for the card box (counter and order sheet). Blocked cards are checked by the server. */
router.get('/ops/cards/series', handle(async (_req, res) => {
  const s = await getSettings();
  res.json({ required: s.card_required, series: s.card_series.map(({ prefix, suffix, from, to, pad }) => ({ prefix, suffix, from, to, pad })) });
}));

/** Live check while staff type a card no.: written the series' way, free or on which basket, and the next free card. */
router.get('/ops/cards/check', handle(async (req, res) => {
  const q = parse(z.object({ card: z.string().trim().max(60).default(''), series: z.coerce.number().int().min(0).max(19).optional(), except: z.coerce.number().int().min(0).max(MAX_ID).default(0) }), req.query);
  const s = await getSettings();
  const x = q.series !== undefined ? s.card_series[q.series] : undefined;
  const nextFree = x ? await nextFreeCard(x) : null;
  if (!q.card) { res.json({ card: null, ok: false, next_free: nextFree }); return; }
  try {
    const card = checkCard(s, q.card);
    const busy = card ? await cardInUse(card, q.except) : undefined;
    if (busy) { res.json({ card, ok: false, problem: `${card} is on ${busy.order_no} (${busy.status.toLowerCase()}, not collected yet). Use another card.`, next_free: nextFree }); return; }
    res.json({ card, ok: true, next_free: nextFree });
  } catch (e) {
    if (e instanceof HttpError) { res.json({ card: null, ok: false, problem: e.message, next_free: nextFree }); return; }
    throw e;
  }
}));

/** Change the basket card on an order that hasn't been collected (wrong card typed, card lost). */
router.patch('/ops/orders/:id/card', handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  const cardInput = z.string().trim().max(60);
  const b = parse(z.object({ tagNo: cardInput.optional(), lineCards: z.array(cardInput).min(1).max(50).optional() })
    .refine(x => x.tagNo !== undefined || x.lineCards, 'Enter basket cards.'), req.body);
  await db.tx(async () => {
    await db.lockRow('orders', id);
    await db.lockRow('workspaces', workspaceId());
    const o = await getOrderRow(id);
    if (!['RECEIVED', 'WASHING', 'READY'].includes(o.status)) throw new HttpError(409, `${o.order_no} is ${o.status.toLowerCase()}; its card can't be changed.`);
    await assertEditable(id);
    const lines = await db.all<{ line_no: number; tag_no: string | null }>('SELECT line_no, tag_no FROM invoice_items WHERE order_id = ? ORDER BY line_no', [id]);
    if (b.lineCards && b.lineCards.length !== lines.length) throw new HttpError(400, 'Enter one basket assignment per service line.');
    if (!b.lineCards && o.basket_cards) throw new HttpError(409, 'Update the basket cards by service on the latest counter screen.');
    const raw = b.lineCards ?? Array.from({ length: Math.max(1, lines.length) }, () => b.tagNo ?? '');
    const { tagNos, tag_no: card, basket_cards: basketCards } = await invoiceCards(await getSettings(), raw, id);
    const changed = card !== o.tag_no || basketCards !== o.basket_cards || lines.some((line, index) => line.tag_no !== tagNos[index]);
    await db.run(`UPDATE orders SET tag_no = ?, tag_key = ?, basket_cards = ?, updated_at = ? WHERE workspace_id = ${workspaceId()} AND id = ?`,
      [card, card ? codeKey(card) : null, basketCards, nowIso(), id]).catch((e: unknown) => {
      if (isUniqueError(e)) throw new HttpError(409, `Card ${card} was just given to another basket. Use another card.`, { code: 'CARD_IN_USE' });
      throw e;
    });
    for (const [index, line] of lines.entries()) {
      const tag = tagNos[index];
      await db.run('UPDATE invoice_items SET tag_no = ?, tag_key = ? WHERE workspace_id = ? AND order_id = ? AND line_no = ?',
        [tag, tag ? codeKey(tag) : null, workspaceId(), id, line.line_no]);
    }
    // Codes issued for the previous basket assignment must not confirm the updated order.
    if (changed) await db.run(`DELETE FROM confirm_requests WHERE workspace_id = ${workspaceId()} AND (order_id = ? AND status = 'WAITING')`, [id]);
    const assignment = basketCards ?? card;
    await addEvent(id, 'CARD', assignment ? `Basket cards assigned: ${assignment}` : 'Basket card removed', actor(req).id);
    await logActivity(actor(req).id, 'ORDER_CARD', 'order', o.order_no, assignment ?? 'removed');
  });
  res.json(await orderDetail(id));
}));

/* ------------------------------------------------------------------ photos */

/** Staff take or upload the student's photo at the counter (also after approval). */
router.post('/ops/students/:id/photo', photoUpload.single('photo'), handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  const file = req.file;
  if (!file) throw new HttpError(400, 'Choose a photo.');
  await db.tx(async () => {
    await db.lockRow('users', id);
    const before = await studentProfile(id);
    const name = await savePhoto(file);
    await db.run(`UPDATE users SET photo = ? WHERE id IN (SELECT id FROM users) AND (id = ?)`, [name, id]);
    if (typeof before.photo === 'string' && before.photo) await removeFile(before.photo);
    await resetPhotoReview(id);
    await logActivity(actor(req).id, 'PHOTO_SET', 'student', before.id_card_no);
  });
  res.json(await counterCard(id));
}));
router.delete('/ops/students/:id/photo', handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  await db.tx(async () => {
    await db.lockRow('users', id);
    const before = await studentProfile(id);
    await db.run(`UPDATE users SET photo = NULL WHERE id IN (SELECT id FROM users) AND (id = ?)`, [id]);
    if (typeof before.photo === 'string' && before.photo) await removeFile(before.photo);
    await resetPhotoReview(id);
    await logActivity(actor(req).id, 'PHOTO_REMOVED', 'student', before.id_card_no);
  });
  res.json(await counterCard(id));
}));

/* -------------------------------------------------------------- complaints */

router.get('/ops/complaints', handle(async (req, res) => {
  const f = parse(z.object({
    status: z.enum(['OPEN', 'NEW', 'IN_PROGRESS', 'RESOLVED', '']).optional(),
    q: z.string().max(80).optional(), category: z.string().max(60).optional(), columns:tableParameter,
    limit: z.coerce.number().int().min(1).max(1000).optional(), offset: z.coerce.number().int().min(0).optional(),
  }), req.query);
  const rows = await listComplaints({ ...f, status: f.status || undefined });
  res.json({ rows, total: (rows as unknown as { total: number }).total, categories: COMPLAINT_CATEGORIES });
}));

router.get('/ops/complaints/:id', handle(async (req, res) => res.json(await complaintDetail(parse(zId, req.params.id)))));

router.post('/ops/complaints/:id/update', handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  const b = parse(z.object({ status: z.enum(['OPEN', 'IN_PROGRESS', 'RESOLVED']).optional(), message: z.string().trim().max(1000).default('') }), req.body);
  await db.tx(async () => {
    await db.lockRow('complaints', id);
    const c = await complaintDetail(id);
    if (!b.message && (!b.status || b.status === c.status)) throw new HttpError(400, 'Write a reply or change the status.');
    const at = nowIso();
    await db.run(`INSERT INTO complaint_updates (workspace_id, complaint_id, by_user, status, message, at) VALUES (${workspaceId()}, ?,?,?,?,?)`, [id, actor(req).id, b.status && b.status !== c.status ? b.status : null, b.message || null, at]);
    await db.run(`UPDATE complaints SET status = COALESCE(?, status), updated_at = ? WHERE workspace_id = ${workspaceId()} AND (id = ?)`, [b.status ?? null, at, id]);
    await notify(c.student_id, b.status === 'RESOLVED' ? 'Complaint resolved' : 'Reply on your complaint', b.message || `Status: ${(b.status ?? c.status).replace('_', ' ').toLowerCase()}`);
    await logActivity(actor(req).id, 'COMPLAINT_UPDATED', 'complaint', id, `${b.status ?? ''} ${b.message}`.trim());
  });
  res.json(await complaintDetail(id));
}));

router.post('/ops/customers/:id/claim-code',handle(async (req,res)=>{
  res.json(await issueCustomerClaim(parse(zId,req.params.id),actor(req).id));
}));

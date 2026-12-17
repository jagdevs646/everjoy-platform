import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { has } from './access.js';
import { loadUser } from './auth.js';
import { db, logActivity } from './db.js';
import { checkStudentEmailDomain } from './otp.js';
import { getSettings } from './rules.js';
import { zIdCard, zMobile, zRoom } from './routes/public.js';
import { readUpload } from './sheets.js';
import { batches, issueStudentCode, placeholders, usableStudentCode, valueRows } from './student-codes.js';
import { HttpError, nowIso, zDate, zText } from './util.js';
import { outsideWorkspace, workspaceId } from './workspace-context.js';

type Existing = { user_id: number; id_card_no: string; name: string; claimable: number; claimed_at: string | null;
  status: string; email: string | null; left_at: string | null; kind: string; active: number;
  claim_hash: string | null; claim_code_box: string | null; claim_expires_at: string | null };
type Phase = 'READ' | 'CHECK' | 'SAVE' | 'DONE' | 'FAILED';
type Report = (phase: Phase, processed: number, total: number) => void;

const dateCell = z.union([z.literal(''), zDate]);
const studentRow = z.object({
  idCardNo: zIdCard, name: zText(2, 80), mobile: zMobile, hostel: zText(1, 40), roomNo: zRoom,
  email: z.union([z.literal(''), z.string().trim().toLowerCase().max(120).email('not a valid email')]),
  validFrom: dateCell, validUntil: dateCell,
}).refine(r => !r.validFrom || !r.validUntil || r.validFrom <= r.validUntil, { message: 'Valid From must be before Valid Until', path: ['validFrom'] });

function excelDate(v = '') {
  if (/^\d{5}$/.test(v)) return new Date(Date.UTC(1899, 11, 30) + Number(v) * 86400_000).toISOString().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/.exec(v);
  if (!m) return v;
  const y = m[3].length === 2 ? `20${m[3]}` : m[3];
  return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}

async function readExisting(cards: string[]) {
  const found = new Map<string, Existing>();
  for (const batch of batches(cards)) {
    const rows = await db.all<Existing>(`SELECT st.user_id, st.id_card_no, u.name, u.active, st.claimable, st.claimed_at, st.status, st.email, st.left_at, st.kind,
      st.claim_hash, st.claim_code_box, st.claim_expires_at
      FROM students st JOIN users u ON u.id = st.user_id WHERE st.id_card_no IN (${placeholders(batch.length)})`, batch);
    for (const row of rows) found.set(row.id_card_no, row);
  }
  return found;
}

export async function importStudents(file: Buffer, csv: boolean, actorId: number, report: Report = () => {}) {
  const sheet = await readUpload(file, csv);
  if (!sheet.length) throw new HttpError(400, 'The sheet has no rows under the header.');
  const header = sheet[0].cells;
  const hasFrom = 'valid from' in header;
  const hasUntil = 'valid until' in header;
  const required = ['ID Card No', 'Full Name', 'Mobile', 'Hostel', 'Room'];
  const missing = required.filter(column => !(column.toLowerCase() in header));
  if (missing.length) throw new HttpError(400, `Missing column(s): ${missing.join(', ')}. Use the template from this page.`);
  report('CHECK', 0, sheet.length);
  const errors: { row: number; message: string }[] = [];
  const ids = new Set<string>();
  const rows: (z.infer<typeof studentRow> & { row: number })[] = [];
  for (const { row, cells } of sheet) {
    const decoded = studentRow.safeParse({
      idCardNo: cells['id card no'], name: cells['full name'], mobile: cells.mobile, hostel: cells.hostel,
      roomNo: cells.room, email: cells['university email'] ?? '', validFrom: excelDate(cells['valid from']), validUntil: excelDate(cells['valid until']),
    });
    if (!decoded.success) {
      const problem = decoded.error.issues[0];
      errors.push({ row, message: `${String(problem.path[0] ?? '')}: ${problem.message}` });
    } else if (ids.has(decoded.data.idCardNo)) {
      errors.push({ row, message: `ID card ${decoded.data.idCardNo} appears twice in the sheet` });
    } else {
      ids.add(decoded.data.idCardNo);
      rows.push({ ...decoded.data, row });
    }
  }
  const wid = workspaceId();
  return db.tx(async () => {
    await db.lockRow('workspaces', wid);
    const candidates = await readExisting([...ids]);
    const locked = [...candidates.values()].map(r => r.user_id).sort((a, b) => a - b);
    for (const batch of batches(locked)) await db.lockUsers(batch);
    const existing = locked.length ? await readExisting([...ids]) : candidates;
    const lockedIds = new Set(locked);
    const otherCards = [];
    const emailRows = new Map<string, string>();
    const domain = (await getSettings()).student_email_domain;
    const unclaimed = (r: Existing) => r.kind !== 'WALKIN' && r.status === 'ACTIVE' && r.claimable && !r.claimed_at && (r.active || r.left_at);
    for (const row of rows) {
      const previous = existing.get(row.idCardNo);
      if (previous && !lockedIds.has(previous.user_id)) throw new HttpError(409, 'A student was added while the import was running. Upload the sheet again.');
      if (!previous) otherCards.push(row.idCardNo);
    }
    // Jobs may run after submission; use current grants and the locked roster state.
    const restorable = rows.filter(row => existing.get(row.idCardNo)?.left_at);
    if (restorable.length) {
      const actor = await outsideWorkspace(() => loadUser(actorId));
      if (actor?.role !== 'ADMIN' || !has(actor, 'approve')) {
        for (const row of restorable) errors.push({ row: row.row, message: 'Approval permission is required to restore a departed student.' });
      }
    }
    const clashes = new Set<string>();
    for (const batch of batches(otherCards)) {
      const hits = await db.all<{ login_id: string }>(`SELECT login_id FROM users WHERE role = 'STUDENT' AND login_id IN (${placeholders(batch.length)})`, batch);
      for (const hit of hits) clashes.add(hit.login_id);
    }
    const emailOwners = new Map<string, string>();
    const suppliedEmails = [...new Set(rows.filter(r => r.email && (!existing.has(r.idCardNo) || unclaimed(existing.get(r.idCardNo)!))).map(r => r.email))];
    for (const batch of batches(suppliedEmails)) {
      const hits = await db.all<{ email: string; id_card_no: string }>(`SELECT lower(email) AS email, id_card_no FROM students WHERE lower(email) IN (${placeholders(batch.length)})`, batch);
      for (const hit of hits) emailOwners.set(hit.email, hit.id_card_no);
    }
    let checked = errors.length;
    for (const batch of batches(rows)) {
      for (const row of batch) {
        const previous = existing.get(row.idCardNo);
        if (clashes.has(row.idCardNo)) errors.push({ row: row.row, message: `${row.idCardNo} is already a student login ID at this institution` });
        if (previous?.kind === 'WALKIN') errors.push({ row: row.row, message: `${row.idCardNo} belongs to a walk-in customer` });
        if (!row.email || (previous && !unclaimed(previous))) continue;
        if (emailRows.has(row.email)) {
          errors.push({ row: row.row, message: `Email ${row.email} appears twice in the sheet` });
          continue;
        }
        emailRows.set(row.email, row.idCardNo);
        if (row.email === previous?.email?.toLowerCase()) continue;
        try { checkStudentEmailDomain(row.email, domain); } catch (e) { errors.push({ row: row.row, message: (e as Error).message }); continue; }
        const other = emailOwners.get(row.email);
        if (other && other !== row.idCardNo) errors.push({ row: row.row, message: `${row.email} is already used by ${other}` });
      }
      checked += batch.length;
      report('CHECK', checked, sheet.length);
    }
    if (errors.length) throw new HttpError(422, `Nothing was imported. Fix ${errors.length} problem(s) and upload again.`, { errors: errors.slice(0, 200) });

    report('SAVE', 0, rows.length);
    const hostelIds = new Map((await db.all<{ id: number; name: string }>('SELECT id, name FROM hostels')).map(h => [h.name.toLowerCase(), h.id]));
    const newNames = new Map<string, string>();
    for (const { hostel } of rows) {
      const key = hostel.toLowerCase();
      if (!hostelIds.has(key) && !newNames.has(key)) newNames.set(key, hostel);
    }
    for (const batch of batches([...newNames.values()])) {
      const values = batch.map(name => [wid, name]);
      const added = await db.all<{ id: number; name: string }>(`INSERT INTO hostels (workspace_id, name) VALUES ${valueRows(values)} RETURNING id, name`, values.flat());
      for (const hostel of added) hostelIds.set(hostel.name.toLowerCase(), hostel.id);
    }

    let created = 0, updated = 0, restored = 0, reissued = 0, retained = 0;
    const codes: { idCardNo: string; name: string; code: string; expires: string; hasEmail: boolean; reused?: boolean }[] = [];
    const at = nowIso();
    for (const batch of batches(rows)) {
      const incoming = batch.filter(row => !existing.has(row.idCardNo));
      if (incoming.length) {
        const users = incoming.map(row => [wid, 'STUDENT', row.idCardNo, row.name, row.mobile, '', at]);
        // Unclaimed users have no usable password; the login route applies its dummy bcrypt check.
        const added = await db.all<{ id: number; login_id: string }>(`INSERT INTO users (workspace_id, role, login_id, name, mobile, password_hash, created_at)
          VALUES ${valueRows(users)} RETURNING id, login_id`, users.flat());
        const byCard = new Map(added.map(user => [user.login_id, user.id]));
        const records = incoming.map(row => {
          const id = byCard.get(row.idCardNo)!;
          const { code, hash, box, expires } = issueStudentCode(id);
          codes.push({ idCardNo: row.idCardNo, name: row.name, code, expires, hasEmail: !!row.email });
          return [wid, id, row.idCardNo, hostelIds.get(row.hostel.toLowerCase()), row.roomNo, 'ACTIVE', 'HOSTELER',
            row.validFrom || null, row.validUntil || null, 1, hash, box, expires, row.email || null, actorId, at, 'PENDING'];
        });
        await db.run(`INSERT INTO students (workspace_id, user_id, id_card_no, hostel_id, room_no, status, kind, valid_from, valid_until,
          claimable, claim_hash, claim_code_box, claim_expires_at, email, reviewed_by, reviewed_at, photo_review) VALUES ${valueRows(records)}`, records.flat());
        created += records.length;
      }
      const changes: unknown[][] = [];
      const restores: number[] = [];
      const rotations: number[] = [];
      for (const row of batch) {
        const previous = existing.get(row.idCardNo);
        if (!previous) continue;
        const eligible = unclaimed(previous);
        const email = eligible && row.email ? row.email : previous.email;
        const emailChanged = (email ?? '').toLowerCase() !== (previous.email ?? '').toLowerCase();
        // A code already shared with the student stays valid unless its email address changes or the code cannot be recovered.
        const existingCode = eligible && !emailChanged ? usableStudentCode(previous) : null;
        const issue = eligible && !existingCode ? issueStudentCode(previous.user_id) : null;
        changes.push([previous.user_id, hostelIds.get(row.hostel.toLowerCase()), row.roomNo, row.validFrom || null, row.validUntil || null,
          email, issue?.hash ?? null, issue?.box ?? null, issue?.expires ?? null]);
        if (issue) {
          rotations.push(previous.user_id);
          codes.push({ idCardNo: row.idCardNo, name: previous.name, code: issue.code, expires: issue.expires, hasEmail: !!email });
        }
        if (existingCode) {
          retained++;
          codes.push({ idCardNo: row.idCardNo, name: previous.name, ...existingCode, hasEmail: !!email, reused: true });
        }
        if (previous.left_at) restores.push(previous.user_id);
      }
      if (changes.length) {
        await db.run(`WITH incoming(id, hostel, room, starts, ends, email, hash, box, expires) AS (VALUES ${valueRows(changes)})
          UPDATE students AS st SET hostel_id=CAST(incoming.hostel AS INTEGER), room_no=incoming.room, kind='HOSTELER', left_at=NULL,
            ${hasFrom ? 'valid_from=incoming.starts,' : ''} ${hasUntil ? 'valid_until=incoming.ends,' : ''}
            email=incoming.email, email_verified_at=CASE WHEN COALESCE(st.email,'')=COALESCE(incoming.email,'') THEN st.email_verified_at END,
            claim_hash=COALESCE(incoming.hash,st.claim_hash), claim_code_box=COALESCE(incoming.box,st.claim_code_box),
            claim_expires_at=COALESCE(incoming.expires,st.claim_expires_at),
            claim_ticket_hash=CASE WHEN incoming.hash IS NULL THEN st.claim_ticket_hash END,
            claim_ticket_until=CASE WHEN incoming.hash IS NULL THEN st.claim_ticket_until END
          FROM incoming WHERE st.workspace_id=${wid} AND st.user_id=CAST(incoming.id AS INTEGER)`, changes.flat());
        if (restores.length) await db.run(`UPDATE users SET active=1 WHERE workspace_id=${wid} AND id IN (${placeholders(restores.length)})`, restores);
        if (rotations.length) await db.run(`UPDATE users SET token_version=token_version+1 WHERE workspace_id=${wid} AND id IN (${placeholders(rotations.length)})`, rotations);
        restored += restores.length;
        updated += changes.length;
        reissued += rotations.length;
      }
      report('SAVE', created + updated, rows.length);
    }
    const newHostels = [...newNames.values()];
    await logActivity(actorId, 'STUDENTS_IMPORTED', 'student', null, `${created} added, ${updated - restored} updated, ${restored} restored, ${reissued} codes reissued, ${retained} codes retained`);
    const byCard = new Map(codes.map(code => [code.idCardNo, code]));
    return { created, updated, restored, reissued, retained, newHostels, codes: rows.flatMap(row => byCard.get(row.idCardNo) ?? []) };
  });
}

const TTL = 30 * 60_000;
type Job = { campus: number; actor: number; phase: Phase; processed: number; total: number; since: number; elapsed: number;
  finished?: number; result?: Awaited<ReturnType<typeof importStudents>>; error?: string; errors?: { row: number; message: string }[] };
const jobs = new Map<string, Job>();

export function startStudentImport(file: Buffer, csv: boolean, actor: number) {
  const campus = workspaceId();
  const now = Date.now();
  for (const [key, job] of jobs) {
    if (job.finished && (now - job.finished > TTL || (job.campus === campus && job.actor === actor))) jobs.delete(key);
  }
  const active = [...jobs.values()].filter(job => !job.finished);
  if (active.some(job => job.campus === campus)) throw new HttpError(409, 'A student import is already running for this campus.');
  if (active.length >= 4) throw new HttpError(503, 'The import queue is busy. Try again in a minute.');
  const id = randomUUID();
  const job: Job = { campus, actor, phase: 'READ', processed: 0, total: 0, since: now, elapsed: 0 };
  jobs.set(id, job);
  setImmediate(async () => {
    try {
      job.result = await importStudents(file, csv, actor, (phase, processed, total) => {
        if (job.phase !== phase) job.since = Date.now();
        Object.assign(job, { phase, processed, total });
      });
      job.phase = 'DONE';
    } catch (error) {
      job.phase = 'FAILED';
      job.error = error instanceof HttpError ? error.message : 'The import could not finish. No student rows were saved.';
      if (error instanceof HttpError) job.errors = error.details?.errors as Job['errors'];
      else if (!/unique|duplicate/i.test(String((error as Error)?.message))) console.error('Student import failed', (error as { code?: string }).code ?? 'unexpected error');
    } finally {
      job.finished = Date.now();
      job.elapsed = job.finished - now;
      setTimeout(() => jobs.delete(id), TTL).unref();
    }
  });
  return { id };
}

export function studentImportStatus(id: string, actor: number) {
  const job = jobs.get(id);
  if (!job || job.campus !== workspaceId() || job.actor !== actor) throw new HttpError(404, 'This import is no longer available. Check the student list before uploading again.');
  const { phase, processed, total, result, error, errors, elapsed, since } = job;
  const minutes = phase === 'SAVE' && processed > 0 ? Math.max(0, (Date.now() - since) / 60_000 * (total - processed) / processed) : null;
  return { phase, processed, total, minutes, elapsed, result, error, errors };
}

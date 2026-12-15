import { Router } from 'express';
import { z } from 'zod';
import { requireRole, type AuthedRequest } from '../auth.js';
import { db, insertId, logActivity } from '../db.js';
import { orderWhere } from '../queries.js';
import { dayKey, handle, HttpError, nowIso, parse, zDate, zId } from '../util.js';
import { currentWorkspace, workspaceId } from '../workspace-context.js';

export const officeWorkflowRouter = Router();
officeWorkflowRouter.use(['/admin/saved-views', '/admin/exceptions'], requireRole('ADMIN'));
officeWorkflowRouter.use('/ops/exceptions', requireRole('ADMIN','STAFF'));
const actor = (req: unknown) => (req as AuthedRequest).user;
const page = z.enum(['register', 'reports']);
const optionalDate = zDate.or(z.literal('')).optional();
const dateMode = z.enum(['fixed', 'today', 'week', 'month', 'last']);
const savedView = z.object({
  page, name: z.string().trim().min(1).max(60),
  dateMode,
  filters: z.object({
    from: optionalDate, to: optionalDate,
    status: z.enum(['', 'OPEN', 'LATE', 'UNCONFIRMED', 'AGED_UNSIGNED', 'DISPUTED', 'AGED_READY', 'RECEIVED',
      'WASHING', 'READY', 'DELIVERED', 'CANCELLED']).optional(),
    hostel: z.string().trim().max(100).optional(),
    account_tag:z.enum(['','campus','retail','walk_in']).optional(), customerType: z.enum(['', 'STUDENT', 'NON_STUDENT']).optional(),
    payment: z.enum(['', 'DUE', 'PAID', 'WAIVED', 'NONE']).optional(),
    section: z.enum(['laundry', 'money']).optional(),
  }),
}).superRefine(({ page, dateMode, filters }, ctx) => {
  const allowed = page === 'register' ? ['from','to','status','hostel','account_tag','customerType','payment'] : ['from','to','section'];
  if (Object.keys(filters).some(key => !allowed.includes(key))) {
    ctx.addIssue({ code: 'custom', message: 'Choose filters from this page.' });
  }
  if (dateMode === 'fixed' && ((page === 'reports' && (!filters.from || !filters.to))
    || (filters.from && filters.to && filters.from > filters.to))) {
    ctx.addIssue({ code: 'custom', message: 'Choose a valid date range.' });
  }
});

function assertActiveScope() {
  if (currentWorkspace().status !== 'ACTIVE') throw new HttpError(409, 'This workspace is paused.');
}
async function lockEditor() {
  if (db.dialect === 'postgres') await db.run('SELECT id FROM workspaces WHERE id=? FOR NO KEY UPDATE', [workspaceId() > 0 ? workspaceId() : 1]);
}

officeWorkflowRouter.get('/admin/saved-views', handle(async (req, res) => {
  const kind = parse(page, req.query.page);
  const rows = await db.all<{ id:number; name:string; date_mode:string; filters:string }>(
    'SELECT id,name,date_mode,filters FROM office_saved_views WHERE user_id=? AND workspace_scope=? AND page=? ORDER BY LOWER(name),id',
    [actor(req).id, workspaceId(), kind]);
  res.json({ rows: rows.map(({ filters, date_mode, ...row }) => ({ ...row, dateMode: date_mode, filters: JSON.parse(filters) })) });
}));

officeWorkflowRouter.post('/admin/saved-views', handle(async (req, res) => {
  assertActiveScope();
  const { page: kind, name, dateMode, filters } = parse(savedView, req.body);
  const owner = actor(req).id, scope = workspaceId();
  if (kind === 'register' && scope < 0) throw new HttpError(409, 'Pick a workspace first.');
  if (dateMode !== 'fixed') {
    delete filters.from;
    delete filters.to;
  }
  const id = await db.tx(async () => {
    await lockEditor();
    const params = [owner, scope, kind];
    const existing = await db.get('SELECT id FROM office_saved_views WHERE user_id=? AND workspace_scope=? AND page=? AND LOWER(name)=LOWER(?)',
      [...params, name]);
    if (existing) throw new HttpError(409, 'A saved view already has that name.');
    const count = await db.get<{ total:number }>('SELECT COUNT(*) AS total FROM office_saved_views WHERE user_id=? AND workspace_scope=? AND page=?', params);
    if (Number(count?.total) >= 30) throw new HttpError(409, 'Delete an existing view before saving another.');
    return insertId('INSERT INTO office_saved_views(user_id,workspace_scope,page,name,date_mode,filters) VALUES (?,?,?,?,?,?)',
      [...params, name, dateMode, JSON.stringify(filters)]);
  });
  res.status(201).json({ id });
}));

officeWorkflowRouter.delete('/admin/saved-views/:id', handle(async (req, res) => {
  assertActiveScope();
  const id = parse(zId, req.params.id);
  const deleted = await db.run('DELETE FROM office_saved_views WHERE id=? AND user_id=? AND workspace_scope=?',
    [id, actor(req).id, workspaceId()]);
  if (!deleted.changes) throw new HttpError(404, 'Saved view not found.');
  res.status(204).end();
}));

const sourceKind = z.enum(['ORDER', 'COMPLAINT', 'STUDENT']);
const followUpState = z.enum(['OPEN', 'FOLLOWING_UP']);
type InboxSource = { id:number; kind:z.infer<typeof sourceKind>; label:string; created_at:string; reason:string|null; open:number };
type Exception = InboxSource & { assignee_id:number|null; assignee_name:string|null; due_on:string|null; follow_up:z.infer<typeof followUpState>|'RESOLVED' };

function inboxSources(now: string) {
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

const eligibleAssignees = () => db.all<{ id:number; name:string }>(
  `SELECT id,name FROM users WHERE role IN ('ADMIN','STAFF') AND active=1 ORDER BY LOWER(name),id`);

const exceptionList = (personal:boolean) => handle(async (req, res) => {
  const { filter: requested, offset } = parse(z.object({
    filter: z.enum(['open','mine','unassigned','overdue','resolved']).default('open'),
    offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  }), req.query);
  const filter = personal ? 'mine' : requested;
  const today = dayKey();
  const sources = inboxSources(nowIso());
  const criteria = {
    open: 's.open=1',
    mine: 's.open=1 AND u.id=?',
    unassigned: 's.open=1 AND u.id IS NULL',
    overdue: 's.open=1 AND e.due_on<?',
    resolved: 's.open=0 AND e.source_id IS NOT NULL',
  }[filter];
  const filterValues = filter === 'mine' ? [actor(req).id] : filter === 'overdue' ? [today] : [];
  const [rows, assignees] = await Promise.all([
    db.all<Exception & { matched:number }>(`SELECT COUNT(*) OVER() AS matched,s.*,u.id AS assignee_id,u.name AS assignee_name,e.due_on,
      CASE WHEN s.open=0 THEN 'RESOLVED' ELSE COALESCE(e.follow_up,'OPEN') END AS follow_up
      FROM (${sources.sql}) s
      LEFT JOIN office_exceptions e ON e.workspace_id=? AND e.source_kind=s.kind AND e.source_id=s.id
      LEFT JOIN users u ON u.id=e.assignee_id AND u.active=1 AND u.role IN ('ADMIN','STAFF')
      WHERE ${criteria}
      ORDER BY CASE WHEN e.due_on IS NULL THEN 1 ELSE 0 END,e.due_on,s.created_at,s.kind,s.id LIMIT 51 OFFSET ?`,
    [...sources.params, workspaceId(), ...filterValues, offset]),
    personal ? [] : eligibleAssignees(),
  ]);
  res.json({ total: Number(rows[0]?.matched ?? 0), rows: rows.slice(0,50).map(({matched, ...row}) => row), more: rows.length > 50, assignees, today, canEdit: currentWorkspace().status === 'ACTIVE' });
});
officeWorkflowRouter.get('/admin/exceptions', exceptionList(false));
officeWorkflowRouter.get('/ops/exceptions', exceptionList(true));

async function assertSourceOpen(kind: z.infer<typeof sourceKind>, id: number) {
  const sources = inboxSources(nowIso());
  const source = await db.get<{ open:number }>(
    `SELECT s.open FROM (${sources.sql}) s WHERE s.kind=? AND s.id=?`, [...sources.params, kind, id]);
  if (!source) throw new HttpError(404, 'Source record not found.');
  if (!source.open) throw new HttpError(409, 'This source case is no longer open.');
}

officeWorkflowRouter.put('/admin/exceptions/:kind/:id', handle(async (req, res) => {
  assertActiveScope();
  const kind = parse(sourceKind, req.params.kind), id = parse(zId, req.params.id);
  const data = parse(z.object({ assigneeId: zId.nullable(), dueOn: zDate.nullable(), followUp: followUpState }), req.body);
  const scope = workspaceId(), by = actor(req).id;
  await db.tx(async () => {
    await lockEditor();
    await assertSourceOpen(kind,id);
    if (data.assigneeId && !(await eligibleAssignees()).some(row => row.id === data.assigneeId)) {
      throw new HttpError(400, 'Choose an active team member who has access to this workspace.');
    }
    const changed = await db.run(`INSERT INTO office_exceptions(workspace_id,source_kind,source_id,assignee_id,due_on,follow_up,updated_by,updated_at)
      VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(workspace_id,source_kind,source_id) DO UPDATE
      SET assignee_id=excluded.assignee_id,due_on=excluded.due_on,follow_up=excluded.follow_up,updated_by=excluded.updated_by,updated_at=excluded.updated_at
      WHERE COALESCE(office_exceptions.assignee_id,0)<>COALESCE(excluded.assignee_id,0)
        OR COALESCE(office_exceptions.due_on,'')<>COALESCE(excluded.due_on,'')
        OR office_exceptions.follow_up<>excluded.follow_up`,
    [scope, kind, id, data.assigneeId, data.dueOn, data.followUp, by, nowIso()]);
    if (changed.changes) await logActivity(by, 'EXCEPTION_FOLLOW_UP_UPDATED', kind.toLowerCase(), id);
  });
  res.status(204).end();
}));

officeWorkflowRouter.put('/ops/exceptions/:kind/:id', handle(async (req, res) => {
  assertActiveScope();
  const kind = parse(sourceKind, req.params.kind), id = parse(zId, req.params.id);
  const { followUp } = parse(z.strictObject({ followUp:followUpState }), req.body);
  const scope = workspaceId(), by = actor(req).id;
  await db.tx(async () => {
    await lockEditor();
    const assignment = [scope,kind,id,by];
    const where = 'workspace_id=? AND source_kind=? AND source_id=? AND assignee_id=?';
    if (!await db.get(`SELECT source_id FROM office_exceptions WHERE ${where}`, assignment)) {
      throw new HttpError(404, 'Assigned case not found.');
    }
    await assertSourceOpen(kind,id);
    const changed = await db.run(`UPDATE office_exceptions SET follow_up=?,updated_by=?,updated_at=?
      WHERE ${where} AND follow_up<>?`, [followUp,by,nowIso(),...assignment,followUp]);
    if (changed.changes) await logActivity(by, 'EXCEPTION_FOLLOW_UP_UPDATED', kind.toLowerCase(), id);
  });
  res.status(204).end();
}));

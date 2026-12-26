import {defaultCounterHours,type CounterOverride,type Hours} from '../../packages/shared/store-hours.js';
import {counterAvailability} from './counter-hours.js';
import { accessFields, employeeProfileFields, isSuper, has, updateEmployee, validateLocations } from './access.js';
import { canEnrolStudents } from './staff-permissions.js';
import { Router } from 'express';
import { z } from 'zod';
import bcrypt from 'bcryptjs';
import { limited, requireRole, unhit } from './auth.js';
import type { NextFunction, Request, Response } from 'express';
import type { AuthedRequest } from './auth.js';
import { blankInstallation, db, campusClientId, defaultServices, insertId, logActivity } from './db.js';
import { HttpError, handle, codeKey, dayKey, nowIso, parse, zDate, zId } from './util.js';
import { aggregateScopes, currentWorkspace, inWorkspace, outsideWorkspace, type Workspace } from './workspace-context.js';

const publicColumns = 'id,code,name,kind,status,timezone,address';
const registrationPaused = 'Registration is paused for this location.';

export async function visibleWorkspaces(user: AuthedRequest['user'] | undefined): Promise<Workspace[]> {
  if (!user) return db.all(`SELECT ${publicColumns} FROM workspaces WHERE deleted_at IS NULL ORDER BY CASE WHEN kind='CAMPUS' THEN 0 ELSE 1 END,id`);
  if (isSuper(user)) return db.all(`SELECT ${publicColumns} FROM workspaces WHERE deleted_at IS NULL ORDER BY id`);
  if (user.role !== 'STUDENT') return db.all(`SELECT ${publicColumns} FROM workspaces WHERE deleted_at IS NULL AND id IN (SELECT workspace_id FROM staff_workspaces WHERE user_id=?) ORDER BY id`, [user.id]);
  return db.all(`SELECT ${publicColumns} FROM workspaces WHERE deleted_at IS NULL AND id=?`, [user.workspace_id]);
}

export async function selectWorkspace(req: Request, _res: Response, next: NextFunction) {
  try {
    const path = req.path.toLowerCase().replace(/\/+$/, '');
    const user = (req as AuthedRequest).user;
    if (path.startsWith('/auth/employee/') || ['/health','/access/workspaces','/auth/logout'].includes(path)) return next();
    const requested = path === '/auth/me' ? undefined : req.get('x-ej-workspace');
    const aggregate = aggregateScopes.find(w => String(w.id) === requested);
    if (aggregate) {
      if (user && isSuper(user) && path.startsWith('/admin/master/')) return next();
      if (!user || !isSuper(user)) throw new HttpError(403, 'No access here.');
      if (path === '/auth/me' || path === '/auth/password') return next();
      if (/^\/admin\/staff\/roles(?:\/\d+)?$/.test(path) || path.startsWith('/admin/workspaces') || /^\/admin\/staff\/\d+\/(logins|revoke)$/.test(path) || /^\/admin\/staff(?:\/\d+)?\/access$/.test(path)) return next();
      if ((path === '/admin/saved-views' && ['GET','POST'].includes(req.method))
        || (/^\/admin\/saved-views\/\d+$/.test(path) && req.method === 'DELETE')) return inWorkspace(aggregate, next);
      if ((path === '/admin/data-exports' && ['GET','POST'].includes(req.method))
        || (/^\/admin\/data-exports\/[0-9a-f-]+$/.test(path) && req.method === 'DELETE')
        || (/^\/admin\/data-exports\/[0-9a-f-]+\/download$/.test(path) && req.method === 'GET'))
        return inWorkspace(aggregate, next);
      const reports = ['/admin/overview','/admin/manager-metrics','/admin/stats','/admin/trend','/admin/report','/admin/export','/admin/activity','/admin/backup','/admin/shift-closes','/admin/staff'];
      if (req.method !== 'GET' || !(reports.includes(path) || /^\/admin\/staff\/\d+\/report$/.test(path))) throw new HttpError(409, 'Pick a workspace first.');
      return inWorkspace(aggregate, next);
    }
    // A customer must choose an institution or outlet before sending credentials.
    // Never infer it by looking up an identifier across workspaces or employee accounts.
    const entering = ['/auth/login','/auth/login/otp','/auth/forgot','/auth/claim','/auth/claim/password','/auth/signup','/auth/customer-signup'].includes(path);
    if (entering || (!user && path === '/public/info' && requested)) {
      const choices = await db.all<Workspace>(`SELECT ${publicColumns} FROM workspaces WHERE deleted_at IS NULL ORDER BY id`);
      const outlets = choices.filter(w => w.kind === 'RETAIL');
      const chosen = requested ? choices.find(w => String(w.id) === requested)
        : path === '/auth/customer-signup' && outlets.length === 1 ? outlets[0] : undefined;
      if (!chosen) throw new HttpError(400, 'Choose your university or store.', { code:'CHOOSE_CAMPUS' });
      if (user && (user.role !== 'STUDENT' || user.workspace_id !== chosen.id)) throw new HttpError(403,'Sign out before switching accounts.');
      if (chosen.status === 'PAUSED' && ['/auth/signup','/auth/customer-signup','/auth/claim','/auth/claim/password'].includes(path))
        throw new HttpError(409,registrationPaused);
      return inWorkspace(chosen,next);
    }
    if (['/auth/otp','/auth/otp/resend'].includes(path) && typeof req.body?.challenge === 'string') {
      const workspace = await db.get<Workspace>('SELECT w.* FROM workspaces w JOIN login_challenges c ON c.workspace_id=w.id WHERE w.deleted_at IS NULL AND c.id=?',[req.body.challenge]);
      if (!workspace || (requested && requested !== String(workspace.id)) || (user && (user.role !== 'STUDENT' || user.workspace_id !== workspace.id)))
        throw new HttpError(410, 'This code is no longer valid. Start again.');
      return inWorkspace(workspace,next);
    }
    const choices = await visibleWorkspaces(user);
    const chosen = requested ? choices.find(w => String(w.id) === requested) : choices[0];
    if (!chosen && !requested && (path === '/auth/me' || path === '/auth/password' && user)) return next();
    if (!choices.length && !requested && !user && path === '/public/info') return next();
    if (!chosen) throw new HttpError(403, user ? 'No access here. Ask the admin.' : 'Choose a university.');
    return inWorkspace(chosen, next);
  } catch (error) { next(error); }
}

// Call inside the registration transaction so a pause cannot commit between this check and the account write.
export async function checkRegistrationLocation() {
  // Preserve the workspace lock shared with retail intake. SQLite transactions use BEGIN IMMEDIATE.
  const lock = db.dialect === 'postgres' ? ' FOR NO KEY UPDATE' : '';
  const workspace = await db.get<Pick<Workspace, 'status'>>('SELECT status FROM workspaces WHERE id=? AND deleted_at IS NULL'+lock, [currentWorkspace().id]);
  if (!workspace) throw new HttpError(409, 'This workspace is no longer available.');
  if (workspace.status !== 'ACTIVE') throw new HttpError(409, registrationPaused);
}

// Recheck after acquiring the lock in case intake was queued during deletion.
export async function checkIntakeLocation() {
  const lock=db.dialect==='postgres'?' FOR SHARE':'';
  const found=await db.get('SELECT id FROM workspaces WHERE id=? AND deleted_at IS NULL'+lock,[currentWorkspace().id]);
  if (!found) throw new HttpError(409,'This workspace is no longer available.');
}

export async function assertOrderPrefix(workspace: number, prefix: string, suffix: string) {
  // Serialize changes to order formats with campus creation. Order keys also remain globally unique.
  if (db.dialect === 'postgres') await db.run('SELECT id FROM workspaces WHERE id=1 FOR UPDATE');
  const formats = await outsideWorkspace(() => db.all<{name:string;value:string|null}>(`SELECT w.name,s.value FROM workspaces w
    LEFT JOIN workspace_settings s ON s.workspace_id=w.id AND s.key='order_no_format' WHERE w.id != ?`, [workspace]));
  const part = (s: string) => codeKey(s.replace(/\{(?:YYYY|YY|MM|FY)\}/g,'0'));
  for (const other of formats) {
    const f = other.value ? JSON.parse(other.value) : {prefix:'EJ-',suffix:''};
    const a = part(prefix), b = part(f.prefix);
    const overlaps = a === b || (a.startsWith(b) && /^\d+$/.test(a.slice(b.length))) || (b.startsWith(a) && /^\d+$/.test(b.slice(a.length)));
    if (overlaps && part(suffix) === part(f.suffix)) throw new HttpError(409, 'Choose a different order prefix. This format overlaps ' + other.name + '.');
  }
}

export const workspaceRouter = Router();
workspaceRouter.use('/admin/workspaces', requireRole('ADMIN'));
const addressField=z.string().trim().transform(value=>value.replace(/\s+/g,' ')).pipe(z.string().min(5,'Enter the full address.').max(300));
async function checkAddress(address:string|undefined,id=0){
  if(address && await db.get('SELECT id FROM workspaces WHERE deleted_at IS NULL AND lower(address)=lower(?) AND id<>?',[address,id]))
    throw new HttpError(409,'This address is already in use. Include the building or shop number.');
}
const campusFields = {
  address:addressField.optional(),
  lat:z.number().min(-90).max(90).nullish(), lng:z.number().min(-180).max(180).nullish(),
  name: z.string().trim().min(2).max(80), code: z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9]{1,11}$/).refine(code => !aggregateScopes.some(s => s.code === code), 'Choose another campus code'),
  status: z.enum(['ACTIVE','PAUSED']).default('ACTIVE'), timezone: z.string().max(80).default('Asia/Kolkata').refine(tz => {
    try { new Intl.DateTimeFormat('en',{timeZone:tz}); return true; } catch { return false; }
  }, 'Choose a valid timezone'),
  contact_name: z.string().trim().max(100).default(''), contact_phone: z.string().trim().max(25).default(''),
  contract_from: zDate.or(z.literal('')).default(''), contract_until: zDate.or(z.literal('')).default(''),
  monthly_value: z.number().nonnegative().max(1e12).nullable().default(null), notes: z.string().trim().max(2000).default(''),
};
async function setCampusDetail(id: number, key:'monthly_operating_cost'|'university', value: number | string | null, userId: number) {
  await db.run(`INSERT INTO workspace_settings(workspace_id,key,value,updated_at,updated_by)
    VALUES (?,?,?,?,?) ON CONFLICT(workspace_id,key) DO UPDATE SET
    value=excluded.value,updated_at=excluded.updated_at,updated_by=excluded.updated_by`, [id,key, JSON.stringify(value), nowIso(),userId]);
}

workspaceRouter.post('/admin/workspaces/clients',handle(async(req,res)=>{
  if(!isSuper((req as AuthedRequest).user)) throw new HttpError(403,'No access here.');
  const {name}=parse(z.object({name:z.string().trim().min(2).max(100)}),req.body);
  const id=await outsideWorkspace(()=>campusClientId(name,true));
  if(!id) throw new HttpError(409,'This university is already listed.');
  res.status(201).json({id});
}));

async function assignClient(id:number,kind:string,b:{client_id?:number;university?:string;name:string},creating=false){
  if(kind!=='CAMPUS'){
    if(b.client_id) throw new HttpError(400,'Only campuses belong to universities.');
    return;
  }
  if(!creating && !b.client_id && b.university===undefined) return;
  // Older app builds submit the university name.
  const client=b.client_id ?? await campusClientId(b.university || b.name);
  if(!await db.get('SELECT id FROM campus_clients WHERE id=?',[client])) throw new HttpError(400,'Choose an existing university.');
  await db.run('UPDATE workspaces SET client_id=? WHERE id=?',[client,id]);
}

workspaceRouter.get('/admin/workspaces', handle(async (_req, res) => {
  const rows = await outsideWorkspace(() => db.all<Workspace & {monthly_operating_cost:string|null}>(`SELECT w.*,
    (SELECT name FROM campus_clients c WHERE c.id=w.client_id) AS university,
    (SELECT value FROM workspace_settings a WHERE a.workspace_id=w.id AND a.key='monthly_operating_cost') AS monthly_operating_cost,
    (SELECT COUNT(*) FROM students s WHERE s.workspace_id=w.id AND s.kind!='WALKIN' AND s.left_at IS NULL) AS students,
    (SELECT COUNT(*) FROM students s WHERE s.workspace_id=w.id AND s.kind!='WALKIN' AND s.left_at IS NULL AND s.claimable=1) AS unclaimed,
    (SELECT COUNT(*) FROM orders o WHERE o.workspace_id=w.id AND o.day_key=? AND o.status!='CANCELLED') AS today_orders,
    (SELECT COUNT(*) FROM staff_workspaces a WHERE a.workspace_id=w.id) AS staff_count
    FROM workspaces w WHERE w.deleted_at IS NULL ORDER BY w.id`, [dayKey()]));
  const hours=await outsideWorkspace(()=>db.all<{workspace_id:number;key:string;value:string}>(`SELECT workspace_id,key,value
    FROM workspace_settings WHERE key IN ('store_open','store_close','store_days','store_hours_enabled','store_override')`));
  const byLocation=new Map<number,Partial<Hours & {store_hours_enabled:boolean;store_override:CounterOverride|null}>>();
  for(const value of hours){
    byLocation.set(value.workspace_id,{...byLocation.get(value.workspace_id),[value.key]:JSON.parse(value.value)});
  }
  const now=new Date();
  res.json({
    clients:await db.all('SELECT id,name FROM campus_clients ORDER BY name_key'),
    rows:rows.map(row=>({
      ...row,monthly_operating_cost:JSON.parse(row.monthly_operating_cost||'null'),
      counter_availability:inWorkspace(row,()=>counterAvailability({
        ...defaultCounterHours,store_hours_enabled:false,store_override:null,...byLocation.get(row.id),
      },now)),
    })),
  });

}));
const schema = z.object({...campusFields, client_id:zId.optional(), university:z.string().trim().max(100).optional(), monthly_operating_cost:z.number().nonnegative().max(1e12).nullable().optional()});
const pinValid = (b:{lat?:number|null;lng?:number|null}) => (b.lat == null) === (b.lng == null);
const datesValid = (b:{contract_from:string;contract_until:string}) => !b.contract_until || !b.contract_from || b.contract_until >= b.contract_from;

workspaceRouter.post('/admin/workspaces', handle(async (req,res) => {
  const b = parse(schema.extend({address:addressField,kind:z.enum(['CAMPUS','RETAIL']).default('CAMPUS'),copy_from:zId.optional(),hostels:z.array(z.string().trim().min(1).max(40)).max(200).default([])}).refine(datesValid,'Check the contract dates').refine(pinValid,'Provide both latitude and longitude.'),req.body);
  const result = await outsideWorkspace(() => db.tx(async () => {
    // The first workspace has no row to lock on a new installation.
    if (db.dialect === 'postgres') await db.run("SELECT name FROM schema_versions WHERE name='hybrid-workspaces' FOR UPDATE");
    await db.lockRow('workspaces',1);
    const source = await db.get<{id:number}>('SELECT id FROM workspaces WHERE deleted_at IS NULL AND kind=? AND (?=0 OR id=?) ORDER BY id LIMIT 1',[b.kind,b.copy_from??0,b.copy_from??0]);
    if (b.copy_from && !source) throw new HttpError(400,'Choose a source workspace of the same type.');
    if (b.kind==='RETAIL' && b.hostels.length) throw new HttpError(400,'Only campuses can have hostels.');
    if (await db.get('SELECT id FROM workspaces WHERE code=?',[b.code])) throw new HttpError(409,'This campus code is in use.');
    await checkAddress(b.address);
    await assertOrderPrefix(0,b.code+'-','');
    const id = await insertId(`INSERT INTO workspaces(kind,name,code,status,timezone,address,lat,lng,contact_name,contact_phone,contract_from,contract_until,monthly_value,notes)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,[b.kind,b.name,b.code,b.status,b.timezone,b.address,b.lat??null,b.lng??null,b.contact_name,b.contact_phone,b.contract_from,b.contract_until,b.monthly_value,b.notes]);
    if (source) await db.run(`INSERT INTO workspace_settings(workspace_id,key,value,updated_at,updated_by)
      SELECT ?,key,value,updated_at,updated_by FROM workspace_settings WHERE workspace_id=? AND key NOT IN ('order_no_format','upi_qr_file','monthly_operating_cost','university','billing')`, [id,source.id]);
    await db.run("INSERT INTO workspace_settings(workspace_id,key,value,updated_at) VALUES (?,'order_no_format',?,?)",
      [id,JSON.stringify({prefix:b.code+'-',suffix:'',start:1001,pad:0,reset:'NEVER'}),nowIso()]);
    if (source) await db.run(`INSERT INTO services(workspace_id,name,unit,rate,hosteler_rate,uses_allowance,active,sort,garment_rates,created_at)
      SELECT ?,name,unit,rate,hosteler_rate,uses_allowance,active,sort,garment_rates,created_at FROM services WHERE workspace_id=? AND deleted_at IS NULL`,[id,source.id]);
    else if (!await blankInstallation()) {
      // No surviving template of this kind. Let getSettings use its built-in defaults.
      const campus=b.kind==='CAMPUS';
      for(const [name,unit,rate,hostel,allowance,sort] of defaultServices()){
        await db.run(`INSERT INTO services(workspace_id,name,unit,rate,hosteler_rate,uses_allowance,sort,created_at)
          VALUES (?,?,?,?,?,?,?,?)`,[id,name,unit,rate,campus?hostel:0,campus?allowance:0,sort,nowIso()]);
      }
    }
    await assignClient(id,b.kind,b,true);
    if (b.monthly_operating_cost != null) await setCampusDetail(id,'monthly_operating_cost',b.monthly_operating_cost,(req as AuthedRequest).user.id);
    for (const hostel of b.hostels) await db.run('INSERT INTO hostels(workspace_id,name) VALUES (?,?)',[id,hostel]);
    await inWorkspace({id,...b},()=>logActivity((req as AuthedRequest).user.id,b.kind==='CAMPUS'?'CAMPUS_CREATED':'RETAIL_CREATED','workspace',id,b.name));
    return { id };
  }));
  res.status(201).json(result);
}));

workspaceRouter.patch('/admin/workspaces/:id', handle(async (req,res) => {
  const id = parse(zId,req.params.id);
  const old = await db.get<Workspace & Record<string,unknown>>('SELECT * FROM workspaces WHERE deleted_at IS NULL AND id=?',[id]);
  if (!old) throw new HttpError(404,'Workspace not found.');
  const b = parse(schema.refine(datesValid,'Check the contract dates').refine(pinValid,'Provide both latitude and longitude.'),{...Object.fromEntries(Object.entries(old).filter(([,v])=>v!==null)),...req.body});
  if (await db.get('SELECT id FROM workspaces WHERE code=? AND id!=?',[b.code,id])) throw new HttpError(409,'This workspace code is in use.');
  await db.tx(async () => {
    await checkAddress(b.address,id);
    await db.run(`UPDATE workspaces SET name=?,code=?,status=?,timezone=?,address=?,lat=?,lng=?,contact_name=?,contact_phone=?,contract_from=?,contract_until=?,monthly_value=?,notes=? WHERE id=? AND deleted_at IS NULL`,
      [b.name,b.code,b.status,b.timezone,b.address??null,b.lat??null,b.lng??null,b.contact_name,b.contact_phone,b.contract_from,b.contract_until,b.monthly_value,b.notes,id]);
    await assignClient(id,old.kind,{...b,client_id:req.body.client_id===undefined && b.university!==undefined?undefined:b.client_id});
    if (old.kind === 'CAMPUS' && b.monthly_operating_cost !== undefined) await setCampusDetail(id,'monthly_operating_cost',b.monthly_operating_cost,(req as AuthedRequest).user.id);
    await inWorkspace(old,()=>logActivity((req as AuthedRequest).user.id,'WORKSPACE_UPDATED','workspace',id,b.name));
  });
  res.json({ok:true});
}));



// Archived locations are excluded from access and assignment. Historical records remain
// available to aggregate reports and the audit trail, with the original workspace code.
workspaceRouter.delete('/admin/workspaces/:id',handle(async(req,res)=>{
  const {user,sessionVersion}=req as AuthedRequest;
  if (!isSuper(user)) throw new HttpError(403,'Only a super admin can delete a workspace.');
  const id=parse(zId,req.params.id);
  const body=parse(z.object({password:z.string().min(1).max(100),code:z.string().trim().toUpperCase().min(2).max(12)}),req.body);
  const key='workspace-delete:'+user.id;
  if (limited(key,5,15*60_000)) throw new HttpError(429,'Too many attempts. Try again in 15 minutes.');
  const admin=await outsideWorkspace(()=>db.get<{password_hash:string}>('SELECT password_hash FROM users WHERE id=?',[user.id]));
  if (!admin || !await bcrypt.compare(body.password,admin.password_hash)) throw new HttpError(403,'Current password is incorrect.');
  unhit(key);
  await outsideWorkspace(()=>db.tx(async()=>{
    // The original workspace row is retained even when archived. Use it to serialize deletes.
    await db.lockRow('workspaces',1);
    if(id!==1) await db.lockRow('workspaces',id);
    await db.lockRow('users',user.id);
    const active=await db.get(`SELECT u.id FROM users u JOIN employee_access e ON e.user_id=u.id
      WHERE u.id=? AND u.active=1 AND u.token_version=? AND u.password_hash=?
      AND e.role_name='SUPER_ADMIN' AND e.status='ACTIVE'`,[user.id,sessionVersion,admin.password_hash]);
    if(!active) throw new HttpError(403,'Sign in again before deleting a workspace.');
    const place=await db.get<Workspace>(`SELECT ${publicColumns} FROM workspaces WHERE id=? AND deleted_at IS NULL`,[id]);
    if(!place) throw new HttpError(404,'Workspace not found.');
    if(body.code!==place.code) throw new HttpError(400,'Enter the workspace code to confirm deletion.');
    if(!await db.get("SELECT id FROM workspaces WHERE status='ACTIVE' AND id<>? AND deleted_at IS NULL",[id]))
      throw new HttpError(409,'Keep at least one active workspace.');
    if(await db.get(`SELECT id FROM orders WHERE workspace_id=? AND deleted_at IS NULL AND status IN ('RECEIVED','WASHING','READY')`,[id])
      || await db.get(`SELECT id FROM home_bookings WHERE workspace_id=? AND state IN ('REQUESTED','ACCEPTED')`,[id]))
      throw new HttpError(409,'Complete or cancel open orders and pickups before deleting this workspace.');
    await db.run("UPDATE workspaces SET deleted_at=?,status='PAUSED' WHERE id=?",[nowIso(),id]);
    await db.run('DELETE FROM staff_workspaces WHERE workspace_id=?',[id]);
    await inWorkspace(place,()=>logActivity(user.id,'WORKSPACE_DELETED','workspace',id,place.name+' · '+place.code));
  }));
  res.json({ok:true});
}));

export async function workingLocations(user: AuthedRequest['user'] | undefined) {
  const places = await visibleWorkspaces(user);
  if (!user || user.role === 'STUDENT') return places;
  return Promise.all(places.map(async w => {
    if(!has(user,'view') || !has(user,'people')) return {...w,pending:0,can_enrol_students:false};
    const pending = await inWorkspace(w, () => db.get<{n:number}>(`SELECT
      (SELECT COUNT(*) FROM students WHERE status='PENDING' OR pending_hostel_id IS NOT NULL) +
      (SELECT COUNT(*) FROM complaints WHERE status!='RESOLVED') +
      (SELECT COUNT(*) FROM orders WHERE status='READY') AS n`));
    const can_enrol_students = has(user,'create') && w.kind === 'CAMPUS' && (user.role === 'ADMIN' || await canEnrolStudents(user.id,w.id));
    return {...w,pending:Number(pending?.n || 0),can_enrol_students};
  }));
}

workspaceRouter.get('/admin/staff/access', requireRole('ADMIN'), handle(async (_req,res) => {
  res.json({rows:await db.all('SELECT user_id,workspace_id,can_enrol_students FROM staff_workspaces ORDER BY user_id,workspace_id')});
}));

export async function assignStaff(userId:number, ids:number[], enrolment?:number[]) {
  const selected = [...new Set(ids)];
  if (!selected.length) throw new HttpError(400,'Choose at least one workspace.');
  const places = await db.all<{id:number;kind:Workspace['kind']}>('SELECT id,kind FROM workspaces WHERE deleted_at IS NULL');
  if (selected.some(id=>!places.some(w=>w.id===id))) throw new HttpError(400,'Choose an existing workspace.');
  if (enrolment?.some(id=>!selected.includes(id) || !places.some(w=>w.id===id && w.kind==='CAMPUS')))
    throw new HttpError(400,'Student enrollment can only be granted for an assigned campus.');
  const grants = enrolment ?? (await db.all<{workspace_id:number}>(
    'SELECT workspace_id FROM staff_workspaces WHERE user_id=? AND can_enrol_students=1',[userId])).map(row=>row.workspace_id);
  await db.run('DELETE FROM staff_workspaces WHERE user_id=?',[userId]);
  for (const id of selected) await db.run('INSERT INTO staff_workspaces(user_id,workspace_id,can_enrol_students) VALUES (?,?,?)',
    [userId,id,grants.includes(id) ? 1 : 0]);
}
workspaceRouter.put('/admin/staff/:id/access', requireRole('ADMIN'), handle(async (req,res) => {
  const id=parse(zId,req.params.id);
  const body=parse(z.object({...accessFields,...employeeProfileFields,workspaces:z.array(zId).max(500), enrolment:z.array(zId).max(500).optional()}),req.body);
  await outsideWorkspace(()=>db.tx(async ()=>{
    const {role}=await updateEmployee(id,(req as AuthedRequest).user.id,body);
    await validateLocations(role,body.workspaces);
    if(role==='SUPER_ADMIN') await db.run('DELETE FROM staff_workspaces WHERE user_id=?',[id]);
    else await assignStaff(id,body.workspaces,body.enrolment);
    await db.run("INSERT INTO activity(workspace_id,actor_id,action,entity,entity_id,detail,created_at) VALUES (NULL,?,'STAFF_ACCESS_CHANGED','user',?,?,?)",[(req as AuthedRequest).user.id,String(id),JSON.stringify({role,customRoleId:body.custom_role_id,status:body.status,permissions:body.permissions,workspaces:body.workspaces,enrolment:body.enrolment}),nowIso()]);
  }));
  res.json({ok:true});
}));

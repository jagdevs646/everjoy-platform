import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import type { AuthUser, AuthedRequest } from './auth.js';
import { db } from './db.js';
import { HttpError, zText } from './util.js';
import { outsideWorkspace } from './workspace-context.js';
import { employeePortalRole, permissionLabels, roleDefaults, roleLabels, type EmployeeAccess, type EmployeeRole, type Permission } from '../../packages/shared/access.js';

// The existing users.role still gates the original business routes. Employee profiles narrow those
// grants further. Missing profiles and unknown routes fail closed. Never read grants from the JWT.
export async function migrateAccess() {
  const key = 'employee-access-v1';
  if (await db.get('SELECT name FROM schema_versions WHERE name=?',[key])) return;
  await db.tx(async () => {
    if (db.dialect === 'postgres') await db.run('LOCK TABLE schema_versions IN EXCLUSIVE MODE');
    if (await db.get('SELECT name FROM schema_versions WHERE name=?',[key])) return;
    await db.run(`CREATE TABLE employee_access (
      user_id INTEGER PRIMARY KEY REFERENCES users(id), email TEXT, role_name TEXT NOT NULL,
      permissions TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('ACTIVE','SUSPENDED','INACTIVE'))
    )`);
    await db.run('CREATE UNIQUE INDEX idx_employee_email ON employee_access(lower(email)) WHERE email IS NOT NULL');
    await db.run('ALTER TABLE home_bookings ADD COLUMN assigned_to INTEGER REFERENCES users(id)');
    await db.run('CREATE INDEX idx_assigned_bookings ON home_bookings(workspace_id, assigned_to, state)');
    await db.run('INSERT INTO schema_versions(name) VALUES (?)',[key]);
  });
}

// Backfill once per identity without changing passwords, existing profiles or locations.
// Only the original bootstrap admin is granted global access automatically.
export async function ensureEmployeeAccess() {
  const initial = process.env.ADMIN_EMAIL?.trim().toLowerCase() ||
    (process.env.NODE_ENV !== 'production' ? 'admin@everjoy.test' : '');
  const rows = await db.all<{id:number;login_id:string;role:string;active:number}>(`SELECT u.id,u.login_id,u.role,u.active
    FROM users u LEFT JOIN employee_access e ON e.user_id=u.id WHERE u.role IN ('STAFF','ADMIN') AND e.user_id IS NULL ORDER BY u.id`);
  await db.tx(async () => {
    for(const u of rows) {
      const role = u.role==='STAFF' ? 'STORE_STAFF' : u.login_id==='ADMIN' ? 'SUPER_ADMIN' : 'ADMIN';
      if(role==='SUPER_ADMIN' && !z.email().safeParse(initial).success) throw new Error('Set ADMIN_EMAIL before starting the API.');
      await db.run(`INSERT INTO employee_access(user_id,email,role_name,permissions,status) VALUES (?,?,?,?,?)
        ON CONFLICT(user_id) DO NOTHING`,[u.id,role==='SUPER_ADMIN'?initial:null,role,JSON.stringify(roleDefaults[role]),u.active?'ACTIVE':'INACTIVE']);
    }
  });
}

type AccessRow = Omit<EmployeeAccess,'permissions'> & {permissions:string};
export const parseAccess = (row:AccessRow): EmployeeAccess => ({...row,permissions:JSON.parse(row.permissions)});
export async function readEmployee(userId:number) {
  const row = await db.get<AccessRow>('SELECT role_name,permissions,status,email FROM employee_access WHERE user_id=?',[userId]);
  return row && parseAccess(row);
}
export const isSuper = (user:AuthUser) => user.role==='ADMIN' && user.employee?.role_name==='SUPER_ADMIN';
export const has = (user:AuthUser, permission:Permission) => isSuper(user) || !!user.employee?.permissions.includes(permission);
export async function canUsePortal(userId:number, portal:'admin'|'staff') {
  const employee = await readEmployee(userId);
  return !!employee && employee.status==='ACTIVE' && employee.permissions.includes('view') &&
    (portal==='admin' ? employeePortalRole(employee.role_name)==='ADMIN' : employee.permissions.includes('counter'));
}

export const employeeEmail = z.string().trim().toLowerCase().pipe(z.email().max(254).or(z.literal('')));
export const accessFields = {
  role_name:z.enum(Object.keys(roleLabels) as EmployeeRole[]).optional(),
  permissions:z.array(z.enum(Object.keys(permissionLabels) as Permission[])).max(50).optional(),
};
export const employeeProfileFields = {
  email:employeeEmail.optional(), status:z.enum(['ACTIVE','SUSPENDED','INACTIVE']).optional(),
  mobile:z.string().trim().regex(/^(?:\d{10})?$/).optional(), name:zText(2,80).optional(),
};
export function permissionsFor(role:EmployeeRole, input?:string[]) {
  return role==='SUPER_ADMIN'|| !input ? roleDefaults[role] : [...new Set(input)];
}
export async function validateLocations(role:EmployeeRole, ids:number[]) {
  if (role==='SUPER_ADMIN') return;
  if (!ids.length) throw new HttpError(400,'Choose at least one workspace.');
  const kind = role==='CAMPUS_MANAGER'?'CAMPUS':role==='STORE_MANAGER'?'RETAIL':null;
  if (kind) {
    const places = await db.all<{id:number}>('SELECT id FROM workspaces WHERE deleted_at IS NULL AND kind=?',[kind]);
    if(ids.some(id=>!places.some(w=>w.id===id))) throw new HttpError(400,kind==='CAMPUS'?'Choose campuses only.':'Choose retail stores only.');
  }
}

// Serialize changes to the shared login namespace. Employee IDs and mobiles are interchangeable at
// sign-in. An employee ID may match a student identifier, but never a different employee's mobile.
export async function checkIdentity(loginId:string, mobile:string|null, email:string|null, role:string, id=0) {
  if(role==='ADMIN' && !email) throw new HttpError(400,'An email address is required for administrative access.');
  await outsideWorkspace(async () => {
    if (db.dialect==='postgres') await db.run('SELECT id FROM workspaces WHERE id=1 FOR NO KEY UPDATE');
    if (await db.get(`SELECT id FROM users WHERE role IN ('ADMIN','STAFF') AND id<>?
      AND (login_id IN (?,?) OR mobile IN (?,?))`,[id,loginId,mobile||null,loginId,mobile||null]))
      throw new HttpError(409,'This employee ID or mobile number is already in use.');
    if (email && await db.get('SELECT user_id FROM employee_access WHERE lower(email)=? AND user_id<>?',[email,id]))
      throw new HttpError(409,'An employee already uses this email address.');
  });
}
export async function insertEmployee(id:number, role:EmployeeRole, email?:string, permissions?:string[]) {
  await db.run("INSERT INTO employee_access(user_id,email,role_name,permissions,status) VALUES (?,?,?,?,'ACTIVE')",
    [id,email||null,role,JSON.stringify(permissionsFor(role,permissions))]);
}

export async function updateEmployee(id:number, actorId:number, changes: {
  name?:string;mobile?:string;email?:string;status?:EmployeeAccess['status'];role_name?:EmployeeRole;permissions?:string[];
}) {
  // Caller runs inside an outsideWorkspace transaction and has already passed the Super Admin gate.
  if (db.dialect==='postgres') await db.run('SELECT id FROM workspaces WHERE id=1 FOR NO KEY UPDATE');
  await db.lockUsers([actorId,id]);
  const actor = await readEmployee(actorId);
  if(actor?.role_name!=='SUPER_ADMIN'||actor.status!=='ACTIVE') throw denied();
  const old = await readEmployee(id);
  const u = await db.get<{login_id:string;mobile:string|null}>("SELECT login_id,mobile FROM users WHERE id=? AND role IN ('STAFF','ADMIN')",[id]);
  if (!old || !u) throw new HttpError(404,'Employee account not found.');
  const role = changes.role_name ?? old.role_name;
  const status = changes.status ?? old.status;
  if(id===actorId && (role!=='SUPER_ADMIN'|| status!=='ACTIVE')) throw new HttpError(400,'You cannot remove your own access.');
  const portal = employeePortalRole(role);
  const mobile = changes.mobile===undefined?u.mobile:changes.mobile||null;
  const email = changes.email===undefined?old.email:changes.email||null;
  await checkIdentity(u.login_id,mobile,email,portal,id);
  const permissions = permissionsFor(role,changes.permissions ?? (role===old.role_name?old.permissions:undefined));
  const revoke = role!==old.role_name || status!==old.status || mobile!==u.mobile || email!==old.email ||
    JSON.stringify([...permissions].sort())!==JSON.stringify([...old.permissions].sort());
  await db.run(`UPDATE users SET role=?, name=COALESCE(?,name),mobile=?,active=?,token_version=token_version+? WHERE id=?`,
    [portal,changes.name??null,mobile,Number(status==='ACTIVE'),Number(revoke),id]);
  await db.run('UPDATE employee_access SET email=?,role_name=?,permissions=?,status=? WHERE user_id=?',
    [email,role,JSON.stringify(permissions),status,id]);
  return {role,loginId:u.login_id};
}

const denied = () => new HttpError(403,'You do not have permission to do this.');
const read = (req:Request) => ['GET','HEAD'].includes(req.method);

function area(path:string):Permission | undefined {
  const [,prefix,key,sub] = path.split('/');
  if (prefix==='files') return 'people';
  if(prefix==='ops') {
    if(key==='delivery') return 'delivery';
    if(key==='shift-closes') return 'billing';
    if(['customers','students','enrol-student','room-changes','complaints','walk-in'].includes(key)) return 'people';
    if(key==='retail' && ['scan','support'].includes(sub)) return 'people';
    if(['cards','sign-rules','orders','exceptions','scan','campus','quote','retail','summary'].includes(key)) return 'orders';
  }
  if(prefix==='admin') {
    if(key==='master') return 'settings';
    if(key==='announcements') return 'notices';
    if(key==='students' || key==='delivery-access' || /^\/admin\/import\/(template\/)?students(?:\/|$)/.test(path)) return 'people';
    if(['settings','order-no','services','upi-qr','laundry-offices','hostels'].includes(key)) return 'settings';
    if(key==='shift-closes') return 'billing';
    if(['saved-views','exceptions'].includes(key)) return 'orders';
    if(['stats','trend','export','report','manager-metrics'].includes(key)) return 'reports';
    if(key==='overview') return 'view';
  }
}

function action(req:Request, path:string): Permission {
  if(read(req)) return /\/claim-code$/.test(path)?'edit':'view';
  if(path.endsWith('/support')) {
    if(req.body?.action==='DELETE') return 'delete';
    if(req.body?.action==='REQUEST') return 'create';
    return 'approve';
  }
  if(req.method==='DELETE') return path.endsWith('/confirm-request')?'edit':'delete';
  if(path.endsWith('/leave')) return 'delete';
  if(/\/(review|status|room-change|waive|dropoff-override|restore|reset-password)$/.test(path) && path!=='/ops/orders/status') return 'approve';
  if(req.method==='POST' && /\/(quote|scan)$/.test(path)) return 'view';
  if(req.method==='POST' && (/\/(students|customers|orders|enrol-student|walk-in|services|announcements|hostels|saved-views|laundry-offices|shift-closes)$/.test(path)
    || path.startsWith('/admin/import/'))) return 'create';
  return 'edit';
}

async function assignedTrip(user:AuthUser, req:Request, path:string) {
  if(!has(user,'delivery')) return false;
  if(read(req)) {
    if(['/ops/delivery','/ops/delivery/summary','/ops/sign-rules'].includes(path)) return true;
  } else {
    if(!has(user,'edit')) return false;
    if(/^\/ops\/delivery\/\d+$/.test(path)) return ['ACCEPT','DISPATCH'].includes(req.body?.action);
  }
  const match = /^\/ops\/orders\/(\d+)(?:\/(confirm|confirm-request|deliver))?$/.exec(path);
  if(!match || (read(req)?!!match[2]:!match[2])) return false;
  if(match[2]?.startsWith('confirm') && (req.method==='DELETE'?req.query.kind:req.body?.kind)!=='PICKUP') return false;
  return !!await db.get("SELECT id FROM home_bookings WHERE assigned_to=? AND order_id=? AND state='DISPATCHED'",[user.id,Number(match[1])]);
}

/** Only this middleware maps HTTP operations to employee capabilities. Existing requireRole
 * and per-workspace checks still run, including the campus enrolment grant. */
export async function authorizeEmployee(req:Request, _res:Response, next:NextFunction) {
  const user = (req as AuthedRequest).user;
  if (!user || user.role==='STUDENT' || isSuper(user)) return next();
  const path = req.path.toLowerCase().replace(/\/+$/,'');
  if(!/^\/(admin|ops|files)(?:\/|$)/.test(path)) return next();
  if(!has(user,'view') || (path.startsWith('/admin/') && user.role!=='ADMIN')) return next(denied());
  const needsBilling = req.body?.payMethod || /\/(pay|waive|payment-window)$/.test(path) || (path==='/ops/retail/orders' && (req.body?.paidNow!==false || req.body?.paymentAt==='BOOKING'));
  if(needsBilling && !has(user,'billing')) return next(denied());
  if(user.employee?.role_name==='DELIVERY_STAFF') return await assignedTrip(user,req,path) ? next() : next(denied());
  if(user.employee?.role_name==='LAUNDRY_STAFF' && !(read(req)?/^\/ops\/(summary|orders(?:\/\d+)?|sign-rules)$/.test(path):path==='/ops/orders/status'))
    return next(denied());
  const key = area(path);
  if(!key) return next(denied());
  const reference = read(req) && ['/admin/settings','/admin/hostels','/admin/laundry-offices'].includes(path);
  if((!reference && !has(user,key)) || !has(user,action(req,path))) return next(denied());
  if((path.endsWith('/assign') || path.endsWith('/drivers') || req.body?.override!==undefined) && !has(user,'approve')) return next(denied());
  if(req.body?.bookingId && !has(user,'delivery')) return next(denied());
  if(path.startsWith('/admin/import/') && req.method==='POST' && !has(user,'edit')) return next(denied());
  if(path==='/ops/retail/orders' && !has(user,'people')) return next(denied());
  next();
}

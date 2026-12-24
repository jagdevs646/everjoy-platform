import { signInAdmin, signInStaff } from './sign-in.js';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { savedViewDates } from '../packages/web/office-workflows.js';
import { createApp } from '../apps/api/app.js';
import { db, insertId } from '../apps/api/db.js';

const app = (await createApp()).listen(0, '127.0.0.1');
await new Promise<void>(resolve => app.once('listening', resolve));
afterAll(() => new Promise<void>((resolve, reject) => app.close(error => error ? reject(error) : resolve())));
const admin = request.agent(app);
const second = request.agent(app);
const staff = request.agent(app);
const campusStaff = request.agent(app);
const content = (agent: ReturnType<typeof request.agent>, url: string, body: object) =>
  agent.post(url).set('x-ej','1').send(body);
let retailStaffId: number;
let campusStaffId: number;
let adminId: number;

async function login(agent: ReturnType<typeof request.agent>, loginId: string, current: string) {
  const auth = loginId.includes('@') ? await signInAdmin(agent, loginId, current) : await signInStaff(agent, loginId, current);
  expect(auth.status, auth.body.error).toBe(200);
  const changed = await content(agent, '/api/auth/password', { current, next:'Password-for-office-2026' });
  expect(changed.status, changed.body.error).toBe(200);
  return auth.body.user.id as number;
}

beforeAll(async () => {
  adminId = await login(admin, 'admin@everjoy.test', process.env.ADMIN_PASSWORD!);
  expect((await content(admin, '/api/admin/staff', { name:'Second admin', loginId:'second-admin', role:'ADMIN', email:'second@everjoy.test', password:'temporary-pass' })).status).toBe(201);
  await login(second, 'second@everjoy.test', 'temporary-pass');
  const added = await content(admin, '/api/admin/staff', { name:'Retail staff', loginId:'retail-staff', workspaces:[2], password:'temporary-pass' });
  expect(added.status, added.body.error).toBe(201);
  retailStaffId = await login(staff, 'retail-staff', 'temporary-pass');
  expect((await content(admin, '/api/admin/staff', { name:'Campus staff', loginId:'campus-staff', workspaces:[1], password:'temporary-pass' })).status).toBe(201);
  campusStaffId = await login(campusStaff, 'campus-staff', 'temporary-pass');
});

it('isolates saved views by account and workspace and stores exact dates or a relative preset', async () => {
  const path = '/api/admin/saved-views';
  const fixed = await content(admin, path, { page:'register', name:'Pending cash', dateMode:'fixed',
    filters:{ from:'2026-12-01', to:'2026-12-31', payment:'DUE', q:'personal name' } });
  expect(fixed.status, fixed.body.error).toBe(201);
  const stored = await admin.get(path + '?page=register');
  expect(stored.body.rows).toEqual([{ id:fixed.body.id,name:'Pending cash',dateMode:'fixed',filters:{ from:'2026-12-01',to:'2026-12-31',payment:'DUE' } }]);
  expect((await admin.get(path + '?page=register').set('x-ej-workspace','2')).body.rows).toEqual([]);
  expect((await second.get(path + '?page=register')).body.rows).toEqual([]);
  expect((await second.delete(`${path}/${fixed.body.id}`).set('x-ej','1')).status).toBe(404);
  expect((await staff.get(path + '?page=reports')).status).toBe(403);
  const rolling = await admin.post(path).set('x-ej','1').set('x-ej-workspace','-1').send({
    page:'reports', name:'Monthly collections', dateMode:'month', filters:{ from:'2026-12-01', to:'2026-12-31', section:'money' },
  });
  expect(rolling.status, rolling.body.error).toBe(201);
  expect((await admin.get(path + '?page=reports').set('x-ej-workspace','-1')).body.rows)
    .toEqual([{ id:rolling.body.id,name:'Monthly collections',dateMode:'month',filters:{ section:'money' } }]);
  expect(savedViewDates('month','reports','2027-01-10')).toEqual({ from:'2027-01-01',to:'2027-01-10' });
  expect(savedViewDates('last','reports','2027-01-10')).toEqual({ from:'2026-12-01',to:'2026-12-31' });
  expect((await admin.delete(`${path}/${fixed.body.id}`).set('x-ej','1')).status).toBe(204);
});

it('scopes an assigned exception, treats identical retries as one update, and follows source resolution', async () => {
  const person = await insertId(`INSERT INTO users (workspace_id,role,login_id,name,password_hash,created_at) VALUES (1,'STUDENT','INBOX-TEST','Test account','unused','2026-12-01T00:00:00Z')`, []);
  const id = await insertId(`INSERT INTO complaints (workspace_id,student_id,category,description,created_at,updated_at) VALUES (1,?,'Delay','Test complaint','2026-12-01T00:00:00Z','2026-12-01T00:00:00Z')`, [person]);
  const hostel = await insertId("INSERT INTO hostels (workspace_id,name) VALUES (1,'Inbox hostel')", []);
  await db.run("INSERT INTO students (workspace_id,user_id,id_card_no,hostel_id,room_no) VALUES (1,?,'EXCEPTION-ID',?,'1')",[person,hostel]);
  const order = await insertId(`INSERT INTO orders (workspace_id,order_no,student_id,hostel_name,room_no,weight_kg,clothes_count,qr_token,received_by,received_at,day_key,month_key,expected_at,updated_at)
    VALUES (1,'INBOX-ORDER',?,'Inbox hostel','1',2,3,'inbox-order-token',?,'2026-12-01T00:00:00Z','2026-12-01','2026-12','2026-12-01T00:01:00Z','2026-12-01T00:01:00Z')`,[person,adminId]);
  const path = '/api/admin/exceptions';
  const edit = (assigneeId:number, scope='1') => admin.put(`${path}/COMPLAINT/${id}`).set('x-ej','1').set('x-ej-workspace',scope)
    .send({ assigneeId, dueOn:'2000-01-01', followUp:'FOLLOWING_UP' });
  expect((await admin.get(path + '?filter=unassigned')).body.rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ id,kind:'COMPLAINT' }),
    expect.objectContaining({ id:person,kind:'STUDENT' }),
    expect.objectContaining({ id:order,kind:'ORDER',reason:'Past promised time',customer_name:'Test account',hostel_name:'Inbox hostel',room_no:'1' }),
  ]));
  expect((await staff.get(path)).status).toBe(403);
  expect((await edit(retailStaffId)).status).toBe(400);
  expect((await edit(adminId,'2')).status).toBe(404);
  expect((await edit(adminId)).status).toBe(204);
  expect((await edit(adminId)).status).toBe(204);
  const activity = await db.get<{ total:number }>(`SELECT COUNT(*) AS total FROM activity WHERE action='EXCEPTION_FOLLOW_UP_UPDATED'`);
  expect(activity?.total).toBe(1);
  expect((await admin.get(path)).body.counts).toMatchObject({mine:1,overdue:1,unassigned:2,open:3});
  for (const filter of ['mine','overdue']) {
    expect((await admin.get(path + '?filter=' + filter)).body.rows).toEqual([expect.objectContaining({ id,assignee_id:adminId,follow_up:'FOLLOWING_UP' })]);
  }
  expect((await admin.get(path + '?filter=overdue').set('x-ej-workspace','2')).body.rows).toEqual([]);
  const staffPath = '/api/ops/exceptions';
  const staffEdit = (body:object) => campusStaff.put(`${staffPath}/COMPLAINT/${id}`).set('x-ej','1').send(body);
  expect((await campusStaff.get(staffPath + '?filter=open')).body.rows).toEqual([]);
  expect((await staffEdit({ followUp:'OPEN' })).status).toBe(404);
  expect((await edit(campusStaffId)).status).toBe(204);
  const myCases = await campusStaff.get(staffPath);
  expect(myCases.body.rows).toEqual([expect.objectContaining({ id,assignee_id:campusStaffId })]);
  expect(myCases.body.assignees).toEqual([]);
  expect((await staffEdit({ followUp:'OPEN',assigneeId:adminId })).status).toBe(400);
  expect((await staffEdit({ followUp:'OPEN' })).status).toBe(204);
  expect((await campusStaff.get(staffPath)).body.rows).toEqual([expect.objectContaining({ id,follow_up:'OPEN' })]);
  expect((await staff.get(staffPath)).body.rows).toEqual([]);
  await db.run("UPDATE complaints SET status='RESOLVED' WHERE id=?", [id]);
  await db.run("UPDATE students SET status='ACTIVE' WHERE user_id=?", [person]);
  await db.run("UPDATE orders SET status='DELIVERED' WHERE id=?", [order]);
  expect((await admin.get(path)).body.rows).toEqual([]);
  expect((await admin.get(path + '?filter=resolved')).body.rows).toEqual([expect.objectContaining({ id,follow_up:'RESOLVED' })]);
  expect((await edit(adminId)).status).toBe(409);
});

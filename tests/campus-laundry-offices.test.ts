import { signInAdmin, signInStaff } from './sign-in.js';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createApp } from '../apps/api/app.js';
import { db } from '../apps/api/db.js';

const app = await createApp({ demo: true });
afterAll(() => db.close());

const admin = request.agent(app);
const staff = request.agent(app);
const student = request.agent(app);
const post = (agent: typeof admin, url: string, body: object) => agent.post('/api' + url).set('x-ej', '1').send(body);
const lookup = (code: string, laundryOfficeId?: number) => staff.get('/api/ops/students/lookup').query({ code, laundryOfficeId });
const saveOffice = (id: number, body: object) => admin.put('/api/admin/laundry-offices/' + id).set('x-ej', '1').send(body);

let hostel: number;
let otherHostel: number;
let studentId: number;
let serviceId: number;
let north: number;
let south: number;

beforeAll(async () => {
  await signInAdmin(admin);
  await signInStaff(staff, 'STAFF1');
  const result = await student.post('/api/auth/login').set({ 'x-ej': '1', 'x-ej-workspace': '1' })
    .send({ loginId: 'EJ2026006', password: process.env.DEMO_PASSWORD! }).expect(200);
  studentId = result.body.user.id;
  const profile = await db.get<{ hostel_id: number }>('SELECT hostel_id FROM students WHERE user_id=?', [studentId]);
  const other = await db.get<{ id: number }>("SELECT id FROM hostels WHERE workspace_id=1 AND name='Girls Hostel 1'");
  const wash = await db.get<{ id: number }>("SELECT id FROM services WHERE workspace_id=1 AND name='Wash & fold'");
  hostel = profile!.hostel_id;
  otherHostel = other!.id;
  serviceId = wash!.id;
  await admin.put('/api/admin/settings').set('x-ej', '1').send({
    card_required: false, sign_dropoff: false, sign_pickup: false, max_active_orders: 0, gst_rate: 0,
  }).expect(200);
});

it('recognises a student with no open order for intake without weakening pickup-only scans', async()=>{
  const input={code:'EJS:EJ2026006',studentLookup:true,garmentTags:true};
  await post(staff,'/ops/scan',input).expect(404);
  const result=await post(staff,'/ops/scan',{...input,intake:true}).expect(200);
  expect(result.body).toEqual({intakeStudent:studentId,matches:[]});
  await post(staff,'/ops/scan',{...input,code:'EJS:unknown',intake:true}).expect(404);
  await post(staff,'/ops/scan',{...input,code:'EJ2:invalid',intake:true}).expect(404);
  await post(student,'/ops/scan',{...input,intake:true}).expect(403);
});

it('routes drop-offs by approved hostel and saves the intake office with each order', async () => {
  const office = (name: string, location: string, hostelIds: number[]) => ({ name, location, hostelIds });
  const line = { serviceId, weightKg: 1, clothesCount: 2 };
  const invoice = { studentId, items: [line] };
  const legacy = { studentId, ...line };

  await lookup('EJS:EJ2026006').expect(200);
  const old = await post(staff, '/ops/orders', { ...legacy, requestId: 'before-office-1' }).expect(201);
  expect(old.body.laundry_office_id).toBeNull();

  north = (await post(admin, '/admin/laundry-offices', office('North Laundry', 'Library entrance', [otherHostel])).expect(201)).body.id;
  expect((await lookup('EJS:EJ2026006').expect(409)).body.details.code).toBe('NO_LAUNDRY_OFFICE');

  south = (await post(admin, '/admin/laundry-offices', office('South Laundry', 'Block B, ground floor', [hostel])).expect(201)).body.id;
  expect((await lookup('EJS:EJ2026006').expect(409)).body.details.code).toBe('CHOOSE_LAUNDRY_OFFICE');
  expect((await lookup('EJS:EJ2026006', north).expect(409)).body.details).toMatchObject({
    code: 'WRONG_LAUNDRY_OFFICE', laundry_office: { id: south, name: 'South Laundry', location: 'Block B, ground floor' },
  });
  expect((await staff.get('/api/ops/students/' + studentId).query({ dropoff: 1, laundryOfficeId: north }).expect(409)).body.details.code)
    .toBe('WRONG_LAUNDRY_OFFICE');
  await staff.get('/api/ops/students/' + studentId).expect(200);
  await lookup('EJS:EJ2026006', south).expect(200);

  const legacyDenied = { ...legacy, laundryOfficeId: north, requestId: 'wrong-office-1' };
  await post(staff, '/ops/quote', legacyDenied).expect(409);
  await post(staff, '/ops/orders', legacyDenied).expect(409);
  await post(staff, '/ops/campus/quote', { ...invoice, laundryOfficeId: north }).expect(409);
  await post(staff, '/ops/campus/orders', { ...invoice, laundryOfficeId: north, requestId: 'wrong-office-2' }).expect(409);
  await post(staff, '/ops/campus/orders', { ...invoice, requestId: 'wrong-office-3' }).expect(409);
  expect(await db.get("SELECT id FROM orders WHERE request_id LIKE 'wrong-office-%'")).toBeUndefined();

  const intake = { ...invoice, laundryOfficeId: south, requestId: 'right-office-1' };
  await post(staff, '/ops/campus/quote', intake).expect(200);
  const order = (await post(staff, '/ops/campus/orders', intake).expect(201)).body;
  expect((await staff.get('/api/ops/summary').expect(200)).body.preferred_office).toBe(south);
  const hits=await post(staff,'/ops/scan',{code:'ej2026006',studentLookup:true}).expect(200);
  const unified=await post(staff,'/ops/scan',{code:'EJS:EJ2026006',studentLookup:true,intake:true}).expect(200);
  expect(unified.body).toEqual({intakeStudent:studentId,matches:hits.body.matches});
  expect(hits.body.matches).toEqual(expect.arrayContaining([expect.objectContaining({id:order.id}),expect.objectContaining({id:old.body.id})]));
  const metrics=(await admin.get('/api/admin/stats/offices').expect(200)).body.rows;
  expect(metrics).toEqual(expect.arrayContaining([
    expect.objectContaining({id:south,received:1,location:'Block B, ground floor'}),
    expect.objectContaining({id:north,washing:0,ready:0,received:0}),
    expect.objectContaining({id:null})
  ]));
  await db.run('UPDATE orders SET expected_at=? WHERE id=?',['2000-01-01T00:00:00.000Z',order.id]);
  for(const status of ['WASHING','READY']){
    await post(staff,'/ops/orders/status',{ids:[order.id],status}).expect(200);
    const rows=(await admin.get('/api/admin/stats/offices').expect(200)).body.rows;
    expect(rows.find((r:{id:number})=>r.id===south)).toMatchObject(
      status==='WASHING'?{received:0,washing:1,ready:0,late:1}:{received:0,washing:0,ready:1,late:0});
  }
  expect(order).toMatchObject({ laundry_office_id: south, laundry_office_name: 'South Laundry' });
  let home = (await student.get('/api/me/home').expect(200)).body;
  expect(home.laundry_office).toMatchObject({ id: south, location: 'Block B, ground floor' });

  await student.patch('/api/me/profile').set('x-ej', '1').send({
    mobile: '9876500006', hostelId: otherHostel, roomNo: 'C-12',
  }).expect(200);
  home = (await student.get('/api/me/home').expect(200)).body;
  expect(home.laundry_office.id).toBe(south);
  await post(staff, '/ops/students/' + studentId + '/room-change', { decision: 'APPROVE' }).expect(200);
  expect((await student.get('/api/me/home').expect(200)).body.laundry_office.id).toBe(north);
  await post(staff, '/ops/campus/orders', { ...intake, requestId: 'stale-office-1' }).expect(409);
  expect((await post(staff, '/ops/campus/orders', intake).expect(200)).body.id).toBe(order.id);
  expect((await student.get('/api/me/orders/' + order.id).expect(200)).body.laundry_office_name).toBe('South Laundry');
  expect((await staff.get('/api/ops/orders/' + old.body.id).expect(200)).body.laundry_office_id).toBeNull();
});

it('limits configuration to campus admins and requires explicit hostel transfers', async () => {
  const body = { name: 'South Laundry', location: 'New location', hostelIds: [hostel, otherHostel] };
  await post(staff, '/admin/laundry-offices', body).expect(403);
  await admin.get('/api/admin/laundry-offices').set('x-ej-workspace', '2').expect(403);
  await saveOffice(south, body).expect(409);
  await saveOffice(south, { ...body, moveHostelIds: [otherHostel] }).expect(200);
  const directory = (await admin.get('/api/admin/laundry-offices').expect(200)).body;
  expect(directory.hostels.find((h: { id: number }) => h.id === otherHostel).laundry_office_id).toBe(south);
  await lookup('EJS:EJ2026006', south).expect(200);
  expect((await admin.get('/api/admin/backup?scope=selected').expect(200)).body.tables.laundry_offices).toHaveLength(2);

  const campus = (await post(admin, '/admin/workspaces', { address:'Other Campus Road', name: 'Other Campus', code: 'OTHER', hostels: ['Other dorm'] }).expect(201)).body.id;
  const dir = (await admin.get('/api/admin/laundry-offices').set('x-ej-workspace', String(campus)).expect(200)).body;
  expect(dir.rows).toEqual([]);
  await saveOffice(south, { ...body, hostelIds: [dir.hostels[0].id] }).expect(400);
  await admin.put('/api/admin/laundry-offices/' + south).set('x-ej', '1').set('x-ej-workspace', String(campus)).send({
    ...body, hostelIds: [dir.hostels[0].id],
  }).expect(404);
});

it('keeps saved semester ranges distinct and removes expired or deleted plans',async()=>{
  const save=(body:object)=>admin.put('/api/admin/settings').set('x-ej','1').send(body);
  const first={from:'2098-01-01',until:'2098-06-30'},second={from:'2098-07-01',until:'2098-12-31'};
  await save({semester_plans:[{from:'2098-02-31',until:first.until}]}).expect(400);
  const r=await save({semester_start:first.from,semester_end:first.until,semester_plans:[second,first,{from:'2020-01-01',until:'2020-12-31'}]}).expect(200);
  expect(r.body.semester_plans).toEqual([first,second]);
  await save({semester_start:second.from,semester_end:second.until,semester_plans:[second]}).expect(200);
  expect((await admin.get('/api/admin/settings').expect(200)).body.semester_plans).toEqual([second]);
  expect((await staff.get('/api/ops/students/semester-plans').expect(200)).body.rows).toEqual([second]);
});

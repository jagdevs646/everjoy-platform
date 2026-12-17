import request from 'supertest';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { createApp } from '../apps/api/app.js';
import { db, insertId } from '../apps/api/db.js';
import { outbox } from '../apps/api/mail.js';
import { nowIso } from '../apps/api/util.js';

const app = await createApp();
const auth = (path:string, workspace:number | null, body:object) => {
  const r = request(app).post('/api/auth/' + path).set('x-ej','1');
  if (workspace !== null) r.set('x-ej-workspace',String(workspace));
  return r.send(body);
};
const emailCode = () => /\d{6}/.exec(outbox.at(-1)!.subject)![0];
const same = { name:'Shared example', idCardNo:'ABC-100', email:'same@uni.test', mobile:'9876509876', roomNo:'A1' };
const login = (workspace:number|null, loginId:string, password:string) => auth('login',workspace,{loginId,password});
const accountIds = new Map<number,number>();
let north:number;

beforeAll(async () => {
  north = await insertId("INSERT INTO workspaces(kind,name,code,timezone) VALUES ('CAMPUS','North University','NORTH','Asia/Kolkata')", []);
  for (const workspace of [1,north]) {
    const hostelId = await insertId('INSERT INTO hostels(workspace_id,name) VALUES (?,?)',[workspace,'Residence']);
    const data = {...same,hostelId,password:'pass-for-'+workspace};
    const started = await auth('signup',workspace,data).expect(202);
    const created = await auth('otp',null,{challenge:started.body.challenge,code:emailCode()}).expect(201);
    accountIds.set(workspace,created.body.user.id);
    await auth('signup',workspace,data).expect(409);
    await db.run(`INSERT INTO workspace_settings(workspace_id,key,value,updated_at) VALUES (?,'student_email_otp','false',?)
      ON CONFLICT(workspace_id,key) DO UPDATE SET value='false'`,[workspace,nowIso()]);
  }
  await db.run('UPDATE users SET login_id=? WHERE id=?',['NORTH-LOGIN',accountIds.get(north)!]);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
afterAll(() => db.close());

it('requires a selected location and scopes all four student identifiers to it', async () => {
  const {body} = await request(app).get('/api/public/info').expect(200);
  expect(body.campuses.map((w:{id:number})=>w.id)).toContain(north);
  expect(body.retail[0].id).toBe(2);
  await login(null,same.idCardNo,'pass-for-1').expect(400);
  await login(north,same.idCardNo,'pass-for-1').expect(401);
  await login(1,'NORTH-LOGIN','pass-for-'+north).expect(401);
  for (const loginId of ['north-login','abc-100','SAME@UNI.TEST','+91 98765 09876']) {
    const result = await login(north,loginId,'pass-for-'+north).expect(200);
    expect(result.body.user).toMatchObject({role:'STUDENT',workspace_id:north,id:accountIds.get(north)});
  }
  const first = await login(1,same.idCardNo,'pass-for-1').expect(200);
  expect(first.body.user.id).toBe(accountIds.get(1));
  expect(accountIds.get(north)).not.toBe(accountIds.get(1));
});

it('cannot sign in an employee, a walk-in or a customer from another outlet',async()=>{
  await login(1,'ADMIN',process.env.ADMIN_PASSWORD!).expect(401);
  await auth('login/otp',1,{loginId:'ADMIN'}).expect(409);
  const guest = await insertId(`INSERT INTO users(workspace_id,role,account_type,login_id,name,mobile,password_hash,active,created_at)
    VALUES (2,'STUDENT','GUEST',NULL,'Walk-in',?,'',0,?)`,[same.mobile,nowIso()]);
  await db.run('INSERT INTO customers(workspace_id,user_id,mobile) VALUES (2,?,?)',[guest,same.mobile]);
  await login(2,same.mobile,'pass-for-1').expect(401);
  await auth('login/otp',2,{loginId:same.mobile}).expect(409);
  const outlet = await insertId("INSERT INTO workspaces(kind,name,code,timezone) VALUES ('RETAIL','West','WEST','Asia/Kolkata')", []);
  const registration = {...same,password:'outlet-pass',address:'West Avenue',email:'retail@laundry.test'};
  await auth('customer-signup',null,registration).expect(400);
  const signup = await auth('customer-signup',outlet,registration).expect(202);
  const account = await auth('otp',null,{challenge:signup.body.challenge,code:emailCode()}).expect(201);
  const started = await auth('login/otp',outlet,{loginId:same.mobile}).expect(200);
  const result = await auth('otp',null,{challenge:started.body.challenge,code:emailCode()}).expect(200);
  expect(result.body.user.id).toBe(account.body.user.id);
  await login(2,same.mobile,'outlet-pass').expect(401);
});

it('binds one-time login and recovery to the original location, contact and account even during a pause', async () => {
  const started = await auth('login/otp',north,{loginId:'north-login'}).expect(200);
  expect(started.body.user).toBeUndefined();
  const verification = {challenge:started.body.challenge,code:emailCode()};
  await db.run("UPDATE workspaces SET status='PAUSED' WHERE id=?",[north]);
  try {
    await auth('otp',1,verification).expect(410);
    const signed = await auth('otp',null,verification).expect(200);
    expect(signed.body.user.id).toBe(accountIds.get(north));
    await auth('otp',null,verification).expect(410);
    const reset = await auth('forgot',north,{loginId:same.email}).expect(200);
    const submission = {challenge:reset.body.challenge,code:emailCode(),newPassword:'changed-pass'};
    await auth('otp',1,submission).expect(410);
    const saved = await auth('otp',north,submission).expect(200);
    expect(saved.body.user.id).toBe(accountIds.get(north));
  } finally {
    await db.run("UPDATE workspaces SET status='ACTIVE' WHERE id=?",[north]);
  }
  await login(1,same.idCardNo,'pass-for-1').expect(200);
  await login(north,'NORTH-LOGIN','changed-pass').expect(200);
  const stale = await auth('login/otp',north,{loginId:same.email}).expect(200);
  await db.run('UPDATE students SET email_verified_at=NULL WHERE user_id=?',[accountIds.get(north)!]);
  await auth('otp',null,{challenge:stale.body.challenge,code:emailCode()}).expect(410);
  await auth('forgot',north,{loginId:same.email}).expect(409);
});

it('blocks pending campus registration during a pause', async () => {
  const hostel = await db.get<{id:number}>('SELECT id FROM hostels WHERE workspace_id=1 ORDER BY id LIMIT 1');
  const data = {...same,idCardNo:'PAUSE-100',email:'pending@uni.test',hostelId:hostel!.id,password:'pending-pass'};
  const setStatus = (status:string) => db.run('UPDATE workspaces SET status=? WHERE id=1',[status]);
  await db.run("UPDATE workspace_settings SET value='true' WHERE workspace_id=1 AND key='student_email_otp'");
  try {
    const started = await auth('signup',1,data).expect(202);
    const code = emailCode();
    await setStatus('PAUSED');
    const blocked = await auth('otp',null,{challenge:started.body.challenge,code}).expect(409);
    expect(blocked.body.error).toBe('Registration is paused for this location.');
    expect(blocked.headers['set-cookie']).toBeUndefined();
    expect(await db.get('SELECT id FROM users WHERE workspace_id=1 AND login_id=?',[data.idCardNo])).toBeUndefined();
  } finally {
    await setStatus('ACTIVE');
    await db.run("UPDATE workspace_settings SET value='false' WHERE workspace_id=1 AND key='student_email_otp'");
  }
});

it('sends SMS only to the registered number and refuses a changed number',async()=>{
  vi.stubEnv('SMS_RELAY_URL','https://relay.example.test/message');
  vi.stubEnv('SMS_RELAY_TOKEN','test');
  const relay = vi.fn<typeof fetch>().mockResolvedValue(new Response(null,{status:204}));
  vi.stubGlobal('fetch',relay);
  await db.run("UPDATE students SET status='ACTIVE' WHERE user_id=?",[accountIds.get(1)!]);
  const first = await auth('login/otp',1,{loginId:same.idCardNo,mobile:'9999999999'}).expect(200);
  const message = JSON.parse(String(relay.mock.calls[0][1]?.body));
  expect(message.mobile).toBe(same.mobile);
  expect(message.code).toMatch(/^\d{6}$/);
  expect(first.body.email_hint).not.toContain(same.mobile);
  const result = await auth('otp',1,{challenge:first.body.challenge,code:message.code}).expect(200);
  expect(result.body.user.id).toBe(accountIds.get(1));
  const next = await auth('forgot',1,{loginId:same.idCardNo}).expect(200);
  const second = JSON.parse(String(relay.mock.calls[1][1]?.body));
  await db.run('UPDATE users SET mobile=? WHERE id=?',['9000000012',accountIds.get(1)!]);
  await auth('otp',1,{challenge:next.body.challenge,code:second.code,newPassword:'reject-this'}).expect(410);
  await login(1,same.idCardNo,'pass-for-1').expect(200);
  const fresh = await auth('forgot',1,{loginId:same.idCardNo}).expect(200);
  const latest = JSON.parse(String(relay.mock.calls[2][1]?.body));
  expect(latest.mobile).toBe('9000000012');
  await auth('otp',1,{challenge:fresh.body.challenge,code:latest.code,newPassword:'fresh-pass'}).expect(200);
  await login(1,same.idCardNo,'fresh-pass').expect(200);
});

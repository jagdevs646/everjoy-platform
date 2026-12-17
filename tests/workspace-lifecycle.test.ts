import {beforeAll,afterAll,it,expect} from 'vitest';
import request from 'supertest';
import {createApp} from '../apps/api/app.js';
import {clearLimit} from '../apps/api/auth.js';
import {db,migrate} from '../apps/api/db.js';
import {signInAdmin,signInStaff} from './sign-in.js';

const app=await createApp({demo:true});
const admin=request.agent(app);
const h={'x-ej':'1','x-ej-workspace':'-1'};
const url='/api/admin/workspaces';
const password=process.env.ADMIN_PASSWORD!;
const list=async()=> (await admin.get(url).set(h).expect(200)).body.rows as {id:number;kind:string;lat:number|null;lng:number|null}[];
beforeAll(async()=>{await signInAdmin(admin);});
afterAll(()=>db.close());

it('stores valid campus map pins and preserves them across partial edits',async()=>{
  const location={name:'City Campus',university:'Example University',address:'24 Main Road',code:'ECITY',kind:'CAMPUS'};
  const add=(pin:object)=>admin.post(url).set(h).send({...location,...pin});
  await add({lat:14}).expect(400);
  await add({lat:0,lng:-181}).expect(400);
  const pin={lat:12.999,lng:77.11};
  const {id}=(await add(pin).expect(201)).body;
  const edit=(values:object)=>admin.patch(url+'/'+id).set(h).send(values);
  await edit({contact_name:'Shreya'}).expect(200);
  expect((await list()).find(w=>w.id===id)).toMatchObject({...pin,university:'Example University'});
  await edit({lat:null}).expect(400);
  await edit({lat:0,lng:0}).expect(200);
  expect((await list()).find(w=>w.id===id)).toMatchObject({lat:0,lng:0});
  await edit({lat:null,lng:null}).expect(200);
  expect((await list()).find(w=>w.id===id)).toMatchObject({lat:null,lng:null});
});

it('requires fresh authentication and confirmation, removes retail access, and preserves history',async()=>{
  const location={name:'Retail outlet',address:'36 Orchard Lane',code:'RETAILNEW',kind:'RETAIL',lat:20,lng:81};
  await admin.put('/api/admin/settings').set({...h,'x-ej-workspace':'2'}).send({upi_id:'previous@bank'}).expect(200);
  await admin.delete(url+'/2').set(h).send({code:'RETAIL',password}).expect(200);
  expect((await request(app).get('/api/public/info').expect(200)).body.retail).toEqual([]);
  const {id}=(await admin.post(url).set(h).send(location).expect(201)).body;
  expect(await db.get("SELECT id FROM services WHERE workspace_id=? AND name='Wash & fold' AND active=1",[id])).toBeTruthy();
  expect(await db.get("SELECT key FROM workspace_settings WHERE workspace_id=? AND key='upi_id'",[id])).toBeUndefined();
  const entry=url+'/'+id;
  const confirm={code:location.code,password};
  const customer=request.agent(app),staff=request.agent(app);
  await signInStaff(staff,'STAFF1');
  const local={'x-ej':'1','x-ej-workspace':String(id)};
  await admin.put('/api/admin/settings').set(local).send({student_email_otp:false}).expect(200);
  const signup=await customer.post('/api/auth/customer-signup').set(local).send({
    name:'Sam Example',address:'24 Garden Street',mobile:'9000090099',password:'sample-password',email:'example@mail.test',
  }).expect(201);
  await staff.delete(entry).set('x-ej','1').send(confirm).expect(403);
  await admin.delete(entry).set(h).send({code:location.code}).expect(400);
  await admin.delete(entry).set(h).send({...confirm,password:'wrong'}).expect(403);
  await admin.delete(entry).set(h).send({...confirm,code:'OTHER'}).expect(400);
  expect((await customer.get('/api/auth/me')).body.user.id).toEqual(signup.body.user.id);
  await admin.delete(entry).set(local).send(confirm).expect(200);
  expect((await customer.get('/api/auth/me')).body.user).toBeNull();
  expect((await list()).some(w=>w.id===id)).toBe(false);
  const publicInfo=(await request(app).get('/api/public/info').expect(200)).body;
  expect(publicInfo.retail).not.toContainEqual(expect.objectContaining({id}));
  await admin.get('/api/admin/settings').set(local).expect(403);
  await admin.patch(entry).set(h).send({name:'New name'}).expect(404);
  await admin.post(url).set(h).send({...location,code:'SHOP3',copy_from:id}).expect(400);
  await admin.post(url).set(h).send({...location,code:'SHOP3'}).expect(201);
  expect(await db.get('SELECT id FROM users WHERE workspace_id=? AND id=?',[id,signup.body.user.id])).toBeTruthy();
  expect(await db.get("SELECT id FROM activity WHERE action='WORKSPACE_DELETED' AND workspace_id=?",[id])).toBeTruthy();
});

it('allows retail-only operation after the last campus closes and starts new campuses from defaults',async()=>{
  const campus=(await list()).find(w=>w.id!==1 && w.kind==='CAMPUS');
  if(campus) await admin.delete(url+'/'+campus.id).set(h).send({code:'ECITY',password}).expect(200);
  const removeCampus=()=>admin.delete(url+'/1').set(h).send({code:'CAMPUS',password});
  await removeCampus().expect(409);
  await db.run("UPDATE orders SET status='CANCELLED' WHERE workspace_id=1 AND status IN ('RECEIVED','WASHING','READY')");
  await removeCampus().expect(200);
  await migrate();
  const info=(await request(app).get('/api/public/info').expect(200)).body;
  expect(info.campuses).toEqual([]);
  const store=info.retail[0];
  await admin.delete(url+'/'+store.id).set(h).send({code:store.code,password}).expect(409);
  const {id}=(await admin.post(url).set(h).send({name:'New campus',code:'FIRST',address:'New Campus Road',hostels:['North']}).expect(201)).body;
  expect(await db.get("SELECT id FROM services WHERE workspace_id=? AND uses_allowance=1",[id])).toBeTruthy();
  expect((await request(app).get('/api/public/info').expect(200)).body.campuses).toHaveLength(1);
});

it('limits repeated password failures',async()=>{
  const {user}= (await admin.get('/api/auth/me')).body;
  clearLimit('workspace-delete:'+user.id);
  const remove=()=>admin.delete(url+'/2').set(h).send({code:'RETAIL',password:'invalid'});
  for(let n=0;n<5;n++) await remove().expect(403);
  await remove().expect(429);
});

it('keeps empty clients and assigns campuses by client ID',async()=>{
  const add=(name:string)=>admin.post(url+'/clients').set(h).send({name});
  const {id}= (await add('North University').expect(201)).body;
  await add(' north  UNIVERSITY ').expect(409);
  expect((await admin.get(url).set(h)).body.clients).toContainEqual({id,name:'North University'});
  const create=(client_id:number,kind='CAMPUS')=>admin.post(url).set(h).send({name:'West',address:'West Road 44',code:'WEST44',kind,client_id});
  await create(id,'RETAIL').expect(400);
  await create(999999).expect(400);
  const campus=(await create(id).expect(201)).body;
  expect((await list()).find(w=>w.id===campus.id)).toMatchObject({client_id:id,university:'North University'});
});

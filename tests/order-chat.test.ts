import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createApp } from '../apps/api/app.js';
import { db, insertId } from '../apps/api/db.js';
import { signInAdmin, signInStaff } from './sign-in.js';

const app=await createApp({demo:true});
const campus={'x-ej':'1','x-ej-workspace':'1'};
const retail={'x-ej':'1','x-ej-workspace':'2'};
const admin=request.agent(app);
const staff=request.agent(app);
const priya=request.agent(app);
const arjun=request.agent(app);
const signup=(agent:typeof admin,loginId:string)=>agent.post('/api/auth/login').set(campus).send({loginId,password:process.env.DEMO_PASSWORD}).expect(200);
const find=(loginId:string,status:string)=>db.get<{id:number;student_id:number}>(`SELECT o.id,o.student_id FROM orders o JOIN users u ON u.id=o.student_id
  WHERE u.login_id=? AND o.status=? ORDER BY o.id DESC LIMIT 1`,[loginId,status]);
const mine=(id:number)=>`/api/me/orders/${id}/chat`;
const counter=(id:number)=>`/api/ops/orders/${id}/chat`;
beforeAll(async()=>{
  await signInAdmin(admin);
  await signInStaff(staff,'STAFF1');
  await signup(priya,'EJ2026001');
  await signup(arjun,'EJ2026002');
});
afterAll(()=>db.close());

it('keeps chat private and allows a single response to each staff invitation',async()=>{
  const {id}= (await find('EJ2026001','WASHING'))!;
  const post=(body:object)=>priya.post(mine(id)).set(campus).send(body);
  await arjun.get(mine(id)).set(campus).expect(404);
  await priya.get(counter(id)).set(campus).expect(403);
  await staff.get(counter(id)).set(retail).expect(403);
  expect((await priya.get(mine(id)).expect(200)).body).toMatchObject({can_reply:false,can_ask_status:false,messages:[]});
  await post({kind:'REPLY',body:'Any update?'}).expect(409);
  await post({kind:'STATUS_REQUEST'}).expect(409);
  await staff.post(counter(id)).set(campus).send({body:'One item needs separate handling.'}).expect(201);
  await post({kind:'REPLY',body:'Okay.'}).expect(409);
  await staff.post(counter(id)).set(campus).send({body:'May we wash the blue shirt separately?',invite_reply:true}).expect(201);
  expect((await priya.get(mine(id)).expect(200)).body.can_reply).toBe(true);
  const reply={kind:'REPLY',body:'Yes, please wash it separately.'};
  const attempts=await Promise.all([post(reply),post(reply)]);
  expect(attempts.map(r=>r.status).sort()).toEqual([201,409]);
  expect((await staff.get(counter(id)).set(campus).expect(200)).body.messages).toMatchObject([
    {kind:'STAFF'},{kind:'STAFF',invite_reply:1},{kind:'REPLY',body:reply.body},
  ]);
  const other = (await find('EJ2026001','READY'))!;
  expect((await priya.get(mine(other.id)).expect(200)).body.messages).toEqual([]);
  const notices=(await priya.get('/api/notifications').expect(200)).body.rows;
  expect(notices.some((row:{order_id:number;title:string})=>row.order_id===id && row.title==='Order message')).toBe(true);
  await db.run("UPDATE orders SET status='DELIVERED' WHERE id=?",[id]);
  expect((await priya.get(mine(id)).expect(200)).body).toMatchObject({open:false,messages:expect.any(Array)});
  await staff.post(counter(id)).set(campus).send({body:'Follow-up'}).expect(409);
});

it('surfaces one late status request in the correct office queue and filters dashboards to assignments',async()=>{
  const {id}= (await find('EJ2026002','RECEIVED'))!;
  const office=await insertId("INSERT INTO laundry_offices(workspace_id,name,location) VALUES (1,'North counter','Ground floor')",[]);
  await db.run('UPDATE orders SET laundry_office_id=? WHERE id=?',[office,id]);
  const ask=()=>arjun.post(mine(id)).set(campus).send({kind:'STATUS_REQUEST'});
  expect((await arjun.get(mine(id)).expect(200)).body.can_ask_status).toBe(true);
  await ask().expect(201);
  await ask().expect(409);
  const dashboard=()=>staff.get('/api/ops/order-dashboard').set(campus);
  const before=(await dashboard().expect(200)).body.rows;
  expect(before).toMatchObject([{id:1,counts:{messages:1},offices:expect.arrayContaining([{id:office,name:'North counter',location:'Ground floor',counts:{received:1,washing:0,ready:0,late:1,messages:1}}])}]);
  const queue=()=>staff.get('/api/ops/orders').set(campus).query({status:'MESSAGES',laundryOffice:office});
  expect((await queue().expect(200)).body.rows).toMatchObject([{id}]);
  await staff.post(counter(id)).set(campus).send({body:'The stain treatment takes longer. We expect it by 5 PM.'}).expect(201);
  expect((await queue().expect(200)).body.total).toBe(0);
  expect((await arjun.get(mine(id)).expect(200)).body).toMatchObject({can_ask_status:false,can_reply:false});
  const employee=(await db.get<{id:number}>("SELECT id FROM users WHERE login_id='STAFF1'"))!;
  await db.run('INSERT INTO staff_workspaces(user_id,workspace_id) VALUES (?,2)',[employee.id]);
  expect((await dashboard().expect(200)).body.rows.map((row:{id:number})=>row.id)).toEqual([1,2]);
  await staff.get(counter(id)).set(retail).expect(404);
});

it('also opens a separate chat for a retail pickup customer',async()=>{
  const customer=request.agent(app);
  const person={mobile:'9000000701',email:'retail-chat@example.test',name:'Retail customer',address:'Example address'};
  await admin.put('/api/admin/settings').set(retail).send({student_email_otp:false,sign_dropoff:false,card_required:false}).expect(200);
  await customer.post('/api/auth/customer-signup').set(retail).send({...person,password:'RetailExample123'}).expect(201);
  const serviceId=(await customer.get('/api/me/home').expect(200)).body.services[0].id;
  const {body:{code}}=await customer.get('/api/me/retail/qr').expect(200);
  const {body:{customerProof}}=await staff.post('/api/ops/retail/scan').set(retail).send({code}).expect(200);
  const {body:{id}}=await staff.post('/api/ops/retail/orders').set(retail).send({...person,customerProof,
    items:[{serviceId,weightKg:1,clothesCount:2}],paymentMode:'CASH',paidNow:false}).expect(201);
  await staff.post(counter(id)).set(retail).send({body:'May we press the collar?',invite_reply:true}).expect(201);
  await customer.post(mine(id)).set(retail).send({kind:'REPLY',body:'Yes, thank you.'}).expect(201);
  expect((await staff.get('/api/ops/order-dashboard').set(campus).expect(200)).body.rows.find((row:{id:number})=>row.id===2).counts.messages).toBe(1);
});

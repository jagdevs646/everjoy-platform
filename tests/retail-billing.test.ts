import {signInAdmin} from './sign-in.js';
import request from 'supertest';
import {afterAll,beforeAll,expect,it} from 'vitest';
import {createApp} from '../apps/api/app.js';
import {db} from '../apps/api/db.js';
import {blankBilling,taxes} from '../packages/shared/billing.js';

const app=await createApp({demo:true});
afterAll(()=>db.close());
const admin=request.agent(app), a=request.agent(app), b=request.agent(app);
const retail={'x-ej':'1','x-ej-workspace':'2'};
const person={mobile:'9000000100',name:'Customer A',address:'Example address'};
const profile={...blankBilling,kind:'regular',legal:'Example laundry',address:'Test street',pin:'560001',gstin:'29ABCDE1234F1ZW',state:'29',sac:'999713'};
const settings=(body:object)=>admin.put('/api/admin/settings').set(retail).send(body);
let serviceId:number;
beforeAll(async()=>{
  await signInAdmin(admin);
  await settings({student_email_otp:false,sign_dropoff:false,sign_pickup:false,card_required:false,
    billing:profile,gst_rate:18,upi_id:'example@upi'}).expect(200);
  for(const [client,mobile] of [[a,person.mobile],[b,'9000000101']] as const)
    await client.post('/api/auth/customer-signup').set(retail).send({...person,mobile,email:mobile+'@mail.test',password:'customer-123'}).expect(201);
  const home=(await a.get('/api/me/home')).body;
  expect(home.info.upi_id).toBe('');
  serviceId=home.services[0].id;
});
async function scan(client:typeof a) {
  const {body:{code}}=await client.get('/api/me/retail/qr').expect(200);
  const {body:{customerProof}}=await admin.post('/api/ops/retail/scan').set(retail).send({code}).expect(200);
  return customerProof;
}
const intake=(paymentAt:string,customerProof?:string)=>admin.post('/api/ops/retail/orders').set(retail).send({
  ...person,items:[{serviceId,weightKg:1,clothesCount:3}],paymentMode:'UPI',paymentAt,customerProof
});
const create=async(paymentAt:string)=>(await intake(paymentAt,await scan(a)).expect(201)).body;
const toggle=(id:number,open:boolean)=>admin.post('/api/ops/retail/orders/'+id+'/payment-window').set(retail).send({open});
const list=async()=>(await a.get('/api/me/payment-windows').expect(200)).body.rows;

it('requires account proof before assigning a counter order to a self-registered mobile',async()=>{
  const missing=await intake('BOOKING').expect(409);
  expect(missing.body.details.code).toBe('CUSTOMER_SCAN_REQUIRED');
  const wrongAccount=await intake('BOOKING',await scan(b)).expect(409);
  expect(wrongAccount.body.details.code).toBe('CUSTOMER_SCAN_REQUIRED');
  expect((await a.get('/api/me/orders').expect(200)).body.rows).toEqual([]);
  expect((await a.get('/api/me/pending').expect(200)).body.requests).toEqual([]);
});

it('preserves the original invoice and limits booking payment to the owner, time and unpaid order',async()=>{
  await settings({billing:{...profile,state:'07'}}).expect(400);
  const order=await create('BOOKING'),id=order.id;
  expect(order.payment_status).toBe('DUE');
  await settings({billing:{...profile,legal:'New name'}}).expect(200);
  const {bill}= (await a.get('/api/me/orders/'+id).expect(200)).body;
  expect(bill.profile.legal).toBe(profile.legal);
  expect(bill.number).not.toBe(order.order_no);
  expect(taxes(3.01,18,bill)).toEqual([['CGST 9%',1.5],['SGST 9%',1.51]]);
  expect(taxes(3.01,18,{...bill,place:'07'})).toEqual([['IGST 18%',3.01]]);
  await b.get('/api/me/orders/'+id).expect(404);
  await b.get('/api/payment-info?order='+id).expect(403);
  await b.get('/api/upi-qr?order='+id).expect(403);
  await a.get('/api/payment-info').expect(403);
  await a.get('/api/payment-info?order='+id).expect(200);
  expect(await list()).toMatchObject([{id}]);
  await toggle(id,false).expect(200);
  expect(await list()).toEqual([]);
  await toggle(id,true).expect(200);
  await db.run("UPDATE orders SET payment_until='2000-01-01T00:00:00.000Z' WHERE id=?",[id]);
  await a.get('/api/payment-info?order='+id).expect(403);
  expect(await list()).toEqual([]);
  await toggle(id,true).expect(200);
  await admin.post('/api/ops/orders/'+id+'/pay').set(retail).send({method:'UPI'}).expect(200);
  await a.get('/api/payment-info?order='+id).expect(403);
  await toggle(id,true).expect(409);
});

it('waits for staff at pickup even after laundry is ready',async()=>{
  const {id,payment_status}=await create('PICKUP');
  expect(payment_status).toBe('DUE');
  await toggle(id,true).expect(409);
  await admin.post('/api/ops/orders/status').set(retail).send({ids:[id],status:'READY'}).expect(200);
  expect(await list()).toEqual([]);
  await toggle(id,true).expect(200);
  expect(await list()).toMatchObject([{id}]);
  await toggle(id,false).expect(200);
  await a.get('/api/payment-info?order='+id).expect(403);
});

it('counts only my matching orders before paging or filtering by status',async()=>{
  const order=await create('PICKUP');
  const params={search:order.order_no,group:'completed'};
  const none=await a.get('/api/me/orders').query(params).expect(200);
  expect(none.body).toMatchObject({rows:[],total:0,counts:{all:1,active:1,ready:0,completed:0}});
  const mine=await a.get('/api/me/orders').query({...params,group:'active'}).expect(200);
  expect(mine.body.rows.map((o:{id:number})=>o.id)).toEqual([order.id]);
  const other=await b.get('/api/me/orders').query(params).expect(200);
  expect(other.body.counts.all).toBe(0);
  const past=await a.get('/api/me/orders').query({until:'2000-01-01T00:00:00.000Z'}).expect(200);
  expect(past.body.counts.all).toBe(0);
  await a.get('/api/me/orders?group=unknown').expect(400);
});

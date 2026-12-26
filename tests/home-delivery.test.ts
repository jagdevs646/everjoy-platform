import {confirmCode} from '../apps/api/signoff.js';
import {scheduleOptions,distanceKm} from '../apps/api/pickup-schedule.js';
import {defaultSettings} from '../apps/api/rules.js';
import { signInAdmin, signInStaff } from './sign-in.js';
import {withinHours,nextOpening} from '../packages/shared/store-hours.js';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createApp } from '../apps/api/app.js';
import { db } from '../apps/api/db.js';
import { addDays, dayKey } from '../apps/api/util.js';

it('includes opening time but excludes closing time and closed days',()=>{
  const hours={store_days:[1,2,3,4,5,6],store_open:'08:00',store_close:'19:00'};
  expect(nextOpening(hours,'2026-12-12','07:59')).toEqual({date:'2026-12-12',time:'08:00'});
  expect(nextOpening(hours,'2026-12-12','19:00')).toEqual({date:'2026-12-14',time:'08:00'});
  expect(nextOpening({...hours,store_close:'08:00'},'2026-12-13','09:00')).toEqual({date:'2026-12-14',time:'00:00'});
  expect(withinHours(hours,'2026-12-12','07:59')).toBe(false);
  expect(withinHours(hours,'2026-12-12','08:00')).toBe(true);
  expect(withinHours(hours,'2026-12-12','18:59')).toBe(true);
  expect(withinHours(hours,'2026-12-12','19:00')).toBe(false);
  expect(withinHours(hours,'2026-12-13','11:00')).toBe(false);
});
const app=await createApp({demo:true});
afterAll(()=>db.close());
const admin=request.agent(app), student=request.agent(app), a=request.agent(app), b=request.agent(app);
const h={'x-ej':'1'}, retail={...h,'x-ej-workspace':'2'};
const person={mobile:'9000000100',name:'Customer A',address:'Old address'};
const addr={label:'Home',house:'21A',locality:'Garden Road',city:'Delhi',postcode:'110001',lat:28.61,lng:77.23};
const me='/api/me/delivery', ops='/api/ops/delivery';
const pickup={day:addDays(dayKey(),1),time:'15:00'};
const settings=(body:object,headers:Record<string,string>=retail)=>admin.put('/api/admin/settings').set(headers).send(body).expect(200);
let customerId:number;
beforeAll(async()=>{
  await signInAdmin(admin);
  await settings({store_days:[1,2,3,4,5,6,7],store_open:'00:00',store_close:'00:00',student_email_otp:false,sign_dropoff:false,sign_pickup:false,card_required:false});
  await settings({student_email_otp:false,monthly_order_limit:0,monthly_kg_limit:0,max_active_orders:0,card_required:false},h);
  await student.post('/api/auth/login').set(h).set('x-ej-workspace','1').send({loginId:'EJ2026001',password:process.env.DEMO_PASSWORD!}).expect(200);
  for (const [client,mobile] of [[a,person.mobile],[b,'9000000101']] as const) {
    const r=await client.post('/api/auth/customer-signup').set(retail).send({...person,mobile,email:mobile+'@mail.test',password:'customer-123'}).expect(201);
    if(client===a) customerId=r.body.user.id;
  }
});
it('hides and denies campus access until one switch enables campus intake',async()=>{
  expect((await student.get('/api/me/home')).body.home_delivery).toBe(false);
  await student.get(me).expect(403);
  await student.post(me+'/addresses').set(retail).send(addr).expect(403);
  await settings({home_delivery:true},h);
  const home=(await student.get('/api/me/home')).body;
  expect(home.home_delivery).toBe(true);
  const serviceId=home.services.find((s:any)=>s.unit==='KG').id;
  const addressId=(await student.post(me+'/addresses').set(h).send(addr).expect(200)).body.id;
  const bookingId=(await student.post(me+'/bookings').set(h).send({...pickup,serviceId,addressId}).expect(201)).body.id;
  expect((await admin.get(ops+'?filter=FREE').set(h).expect(200)).body).toMatchObject({total:1,rows:[{id:bookingId}]});
  expect((await admin.get(ops+'?filter=OUT').set(h).expect(200)).body).toMatchObject({total:0,rows:[]});
  await admin.post(ops+'/'+bookingId).set(retail).send({action:'ACCEPT'}).expect(404);
  await admin.post(ops+'/'+bookingId).set(h).send({action:'ACCEPT'}).expect(200);
  await settings({home_delivery:false},h);
  await student.get(me).expect(403);
  const r=await admin.post('/api/ops/campus/orders').set(h).send({bookingId,studentId:home.profile.id,
    items:[{serviceId,weightKg:1,clothesCount:2}],requestId:'campus-home-test'}).expect(201);
  expect(r.body.delivery_state).toBe('LINKED');
});
it('applies workspace and individual permissions to every address and booking operation',async()=>{
  const path='/api/admin/delivery-access/'+customerId;
  await a.put(path).set(h).send({allowed:true}).expect(403);
  await a.get(ops).expect(403);
  expect((await a.get('/api/me/home')).body.home_delivery).toBe(true);
  await settings({delivery_selected_only:true});
  await a.get(me).expect(403);
  await admin.put(path).set(retail).send({allowed:true}).expect(200);
  await a.get(me).expect(200);
  await b.get(me).expect(403);
  await settings({home_delivery:false});
  await a.post(me+'/addresses').set(h).send(addr).expect(403);
  await a.post(me+'/bookings').set(h).send({...pickup,addressId:1,serviceId:1}).expect(403);
  await settings({home_delivery:true,delivery_selected_only:false});
  await admin.put(path).set(retail).send({allowed:false}).expect(200);
  await a.get(me).expect(403);
  await admin.put(path).set(retail).send({allowed:true}).expect(200);
});
it.each([false,true])('requires delivery permission for entitlement edits (granted: %s)',async(granted)=>{
  const operator=request.agent(app);
  const loginId='delivery-access-'+granted;
  const email=loginId+'@everjoy.test';
  const password='temporary-pass';
  const {body:{id}}=await admin.post('/api/admin/staff').set(retail)
    .send({name:'Delivery access test admin',loginId,email,password,role:'ADMIN',workspaces:[2]}).expect(201);
  const permissions=['view','people','edit',...(granted?['delivery']:[])];
  await admin.put('/api/admin/staff/'+id+'/access').set(retail).send({permissions,workspaces:[2]}).expect(200);
  await signInAdmin(operator,email,password);
  await operator.post('/api/auth/password').set(retail).send({current:password,next:'operator-pass-2026'}).expect(200);

  // Use a fresh customer so the test covers an insert and does not depend on previous entitlement changes.
  const customer=request.agent(app);
  const mobile=granted?'9000000103':'9000000102';
  const {body:{user}}=await customer.post('/api/auth/customer-signup').set(retail)
    .send({...person,mobile,email:mobile+'@mail.test',password:'customer-123'}).expect(201);
  const path='/api/admin/delivery-access/'+user.id;
  const {body:before}=await operator.get(path).set(retail).expect(200);
  await operator.put(path).set(retail).send({allowed:!before.allowed}).expect(granted?200:403);
  const {body:after}=await operator.get(path).set(retail).expect(200);
  expect(after.allowed).toBe(granted?!before.allowed:before.allowed);
});
it('rounds up lead and travel time, respects windows and keeps promises within business hours',()=>{
  const schedule=defaultSettings.pickup_schedule;
  const now=new Date('2026-12-14T04:00:01Z'); // 09:30:01 IST
  const h={store_days:[1,2,3,4,5,6],store_open:'08:00',store_close:'19:00'};
  expect(distanceKm({lat:0,lng:0},{lat:0,lng:1})).toBeCloseTo(111.195,2);
  expect(scheduleOptions(schedule,h,0,now).days[0].slots[0].start).toBe('10:30');
  expect(scheduleOptions(schedule,h,12,now).days[0].slots[0].start).toBe('11:00');
  const promise={...schedule,mode:'within' as const,within:1440};
  expect(scheduleOptions(promise,h,1,now).days).toEqual([{day:'2026-12-15',slots:[{start:'09:30'}]}]);
  expect(scheduleOptions({...promise,within:30},h,11,now).days).toHaveLength(0);
  expect(scheduleOptions({...promise,within:60},h,1,new Date('2026-12-14T13:00Z')).days[0].slots[0].start).toBe('18:59');
});

it('offers only eligible times, enforces the saved address and snapshots the agreed pickup',async()=>{
  const schedule=defaultSettings.pickup_schedule;
  const custom={...schedule,mode:'custom',slots:[{start:'10:00',end:'12:00'},{start:'14:00'}],requirePin:true};
  await admin.put('/api/admin/settings').set(retail).send({pickup_schedule:{...custom,slots:[...custom.slots,{start:'11:00'}]}}).expect(400);
  await settings({pickup_schedule:custom});
  const addressId=(await a.post(me+'/addresses').set(h).send({...addr,lat:null,lng:null}).expect(200)).body.id;
  const options=me+'/options?addressId='+addressId;
  await b.get(options).expect(404);
  expect((await a.get(options)).body.days).toEqual([]);
  await a.post(me+'/addresses').set(h).send({...addr,id:addressId}).expect(200);
  await db.run('UPDATE workspaces SET lat=28.62,lng=77.23 WHERE id=2');
  const result=(await a.get(options).expect(200)).body;
  expect(result.distance).toBeCloseTo(1.1);
  await db.run(`INSERT INTO workspaces(kind,name,code,timezone,lat,lng)
    VALUES ('RETAIL','Nearby','NEARBY','Asia/Kolkata',28.611,77.23)`);
  expect((await a.get(options)).body.distance).toBeCloseTo(0.1);
  await db.run("UPDATE workspaces SET status='PAUSED' WHERE code='NEARBY'");
  expect((await a.get(options)).body.distance).toBeCloseTo(1.1);
  await db.run("DELETE FROM workspaces WHERE code='NEARBY'");
  expect(result.days.find((d:any)=>d.day===pickup.day).slots).toEqual(custom.slots);
  const serviceId=(await a.get('/api/me/home')).body.services[0].id;
  const book=(fields:object)=>a.post(me+'/bookings').set(h).send({addressId,serviceId,...fields});
  await book(pickup).expect(422);
  await book({...pickup,time:'10:00'}).expect(422);
  const id=(await book({...pickup,time:'10:00',end:'12:00'}).expect(201)).body.id;
  await settings({pickup_schedule:{...schedule,mode:'within'}});
  expect((await a.get(me)).body.rows[0].pickup_end).toBe('12:00');
  const cancel=(id:number)=>a.post(me+'/bookings/'+id).set(h).send({action:'CANCEL'}).expect(200);
  await cancel(id);
  await book({within:30}).expect(422);
  const next=(await book({within:60}).expect(201)).body.id;
  expect((await admin.get(ops).set(retail)).body.rows[0].pickup_within).toBe(60);
  await cancel(next);
  await a.delete(me+'/addresses/'+addressId).set(h).expect(200);
  await db.run('UPDATE workspaces SET lat=NULL,lng=NULL WHERE id=2');
  await settings({pickup_schedule:schedule});
});
it('protects saved addresses, snapshots each trip and handles cancellation, intake, dispatch and delivery',async()=>{
  const serviceId=(await a.get('/api/me/home')).body.services.find((s:any)=>s.unit==='KG').id;
  await a.post(me+'/addresses').set(h).send({...addr,lng:400}).expect(400);
  const addressId=(await a.post(me+'/addresses').set(h).send(addr).expect(200)).body.id;
  const work=(await a.post(me+'/addresses').set(h).send({...addr,label:'Work',preferred:true}).expect(200)).body.id;
  expect((await a.get(me)).body.addresses[0].id).toBe(work);
  await b.post(me+'/addresses').set(h).send({...addr,id:addressId}).expect(404);
  await b.delete(me+'/addresses/'+addressId).set(h).expect(404);
  const body={...pickup,addressId,serviceId};
  await settings({store_days:[1+(new Date(dayKey()).getUTCDay()+1)%7]});
  expect((await a.get(me)).body.hours.open).toBe(false);
  await a.post(me+'/bookings').set(h).send(body).expect(409);
  await settings({store_days:[new Date(dayKey()).getUTCDay()||7]});
  await a.post(me+'/bookings').set(h).send(body).expect(422);
  await settings({store_days:[1,2,3,4,5,6,7]});
  await b.post(me+'/bookings').set(h).send(body).expect(404);
  await a.post(me+'/bookings').set(h).send({...body,day:'2000-01-01'}).expect(422);
  const first=(await a.post(me+'/bookings').set(h).send(body).expect(201)).body.id;
  expect((await admin.get(ops+'/summary').set(retail)).body).toMatchObject({pending:1,latest:first});
  expect((await admin.get(ops+'/summary').set(h)).body.pending).toBe(0);
  await settings({store_override:{state:'CLOSED',until:new Date(Date.now()+3600000).toISOString()}});
  const closed=(await a.get(me).expect(200)).body;
  expect(closed.hours).toMatchObject({open:false,override:{state:'CLOSED'}});
  expect(closed.rows).toContainEqual(expect.objectContaining({id:first,state:'REQUESTED'}));
  await a.post(me+'/bookings/'+first).set(h).send({action:'CANCEL'}).expect(200);
  await a.post(me+'/bookings').set(h).send(body).expect(409);
  await settings({store_override:null});
  const bookingId=(await a.post(me+'/bookings').set(h).send(body).expect(201)).body.id;
  await a.post(me+'/bookings').set(h).send(body).expect(409);
  await a.delete(me+'/addresses/'+addressId).set(h).expect(200);
  expect((await admin.get(ops).set(retail)).body.rows[0]).toMatchObject({id:bookingId,lat:addr.lat,address:expect.stringContaining(addr.house)});
  await b.post(me+'/bookings/'+bookingId).set(h).send({action:'CANCEL'}).expect(404);
  await a.post(me+'/bookings/'+bookingId).set(h).send({action:'ACCEPT'}).expect(403);
  const action=(action:string)=>admin.post(ops+'/'+bookingId).set(retail).send({action});
  await action('ACCEPT').expect(200);
  const intake=(mobile:string,key:string)=>admin.post('/api/ops/retail/orders').set(retail).send({...person,mobile,bookingId,
    items:[{serviceId,weightKg:1,clothesCount:3}],paymentMode:'CASH',paidNow:false,requestId:key});
  await intake('9000000101','wrong-user-home').expect(409);
  const order=(await intake(person.mobile,'test-home-1').expect(201)).body;
  await intake(person.mobile,'test-home-2').expect(409);
  expect((await a.get('/api/me/home')).body.open).toHaveLength(1);
  await action('DISPATCH').expect(409);
  await admin.post('/api/ops/orders/status').set(retail).send({ids:[order.id],status:'READY'}).expect(200);
  await action('DISPATCH').expect(200);
  expect((await admin.get(ops+'?filter=OUT').set(retail).expect(200)).body.rows[0].id).toBe(bookingId);
  expect((await a.get(me)).body.rows[0].state).toBe('DISPATCHED');
  await admin.post('/api/ops/orders/'+order.id+'/deliver').set(retail).send({returnedCount:3,payMethod:'CASH'}).expect(200);
  expect((await a.get(me)).body.rows).toEqual([]);
  const rate='/api/me/retail/rate';
  const feedback={id:order.id,stars:4};
  await b.post(rate).set(h).send(feedback).expect(409);
  await a.post(rate).set(h).send(feedback).expect(200);
  await a.post(rate).set(h).send(feedback).expect(409);
  expect(Number((await admin.get('/api/ops/customers/'+customerId).set(retail)).body.rating)).toBe(4);
  expect((await admin.get(ops).set(retail)).body.total).toBe(0);
});

it('adds ready counter orders to the assigned pickup while keeping both handovers independent',async()=>{
  const serviceId=(await a.get('/api/me/home')).body.services.find((s:any)=>s.unit==='KG').id;
  const addressId=(await a.post(me+'/addresses').set(retail).send(addr).expect(200)).body.id;
  const counter='/api/ops/retail';
  async function intake(client:typeof a,mobile:string,paidNow:boolean){
    const {code}=(await client.get('/api/me/retail/qr').expect(200)).body;
    const {customerProof}=(await admin.post(counter+'/scan').set(retail).send({code}).expect(200)).body;
    return (await admin.post(counter+'/orders').set(retail).send({...person,mobile,customerProof,
      items:[{serviceId,weightKg:1,clothesCount:3}],paymentMode:'CASH',paidNow}).expect(201)).body.id as number;
  }
  const ready=await intake(a,person.mobile,true);
  async function previousHomeOrder(savedAddress:number){
    const {id:previous}=(await a.post(me+'/bookings').set(retail)
      .send({...pickup,addressId:savedAddress,serviceId}).expect(201)).body;
    await admin.post(ops+'/'+previous).set(retail).send({action:'ACCEPT'}).expect(200);
    return (await admin.post(counter+'/orders').set(retail).send({...person,bookingId:previous,
      items:[{serviceId,weightKg:1,clothesCount:3}],paymentMode:'CASH',paidNow:false}).expect(201)).body.id as number;
  }
  const unpaid=await previousHomeOrder(addressId);
  const workAddress=(await a.post(me+'/addresses').set(retail).send({...addr,label:'Work',house:'98B'}).expect(200)).body.id;
  const differentDestination=await previousHomeOrder(workAddress);
  const washing=await intake(a,person.mobile,true);
  const other=await intake(b,'9000000101',true);
  await admin.post('/api/ops/orders/status').set(retail).send({ids:[ready,unpaid,other,differentDestination],status:'READY'}).expect(200);
  await admin.post('/api/ops/orders/status').set(retail).send({ids:[washing],status:'WASHING'}).expect(200);

  const driver=request.agent(app);
  const password='courier-temp-26';
  const loginId='courier-combined-trip';
  const {id:driverId}=(await admin.post('/api/admin/staff').set(retail)
    .send({name:'Combined Trip Courier',loginId,password,workspaces:[2]}).expect(201)).body;
  await admin.put('/api/admin/staff/'+driverId+'/access').set(retail).send({role_name:'DELIVERY_STAFF',workspaces:[2]}).expect(200);
  await signInStaff(driver,loginId,password);
  await driver.post('/api/auth/password').set(retail).send({current:password,next:'courier-live-test-26'}).expect(200);

  const {id}=(await a.post(me+'/bookings').set(retail).send({...pickup,addressId,serviceId}).expect(201)).body;
  const path=ops+'/'+id;
  const orderPath=(orderId:number)=>'/api/ops/orders/'+orderId;
  const act=(action:string,orderId?:number)=>driver.post(path).set(retail).send({action,orderId});
  const queue=async(filter='ALL')=>(await driver.get(ops+'?filter='+filter).set(retail).expect(200)).body;
  expect((await queue()).rows).toEqual([]);
  await act('ADD_DELIVERY',ready).expect(404);
  await admin.put(path+'/assign').set(retail).send({user_id:driverId}).expect(200);
  await driver.get(orderPath(ready)).set(retail).expect(403);
  const candidates=(await queue()).rows[0].same_trip_deliveries;
  expect(candidates.map((o:{order_id:number})=>o.order_id).sort()).toEqual([ready,unpaid].sort());
  await act('ADD_DELIVERY',ready).expect(409);
  await act('ACCEPT').expect(200);
  await act('ADD_DELIVERY',other).expect(409);
  await act('ADD_DELIVERY',washing).expect(409);
  await act('ADD_DELIVERY',differentDestination).expect(409);
  await act('ADD_DELIVERY',unpaid).expect(409);
  await admin.post(orderPath(unpaid)+'/pay').set(retail).send({method:'CASH'}).expect(200);
  await a.post(me+'/bookings/'+id).set(retail).send({action:'ADD_DELIVERY',orderId:ready}).expect(403);
  await act('ADD_DELIVERY',ready).expect(200);
  await act('ADD_DELIVERY',ready).expect(409);
  await act('ADD_DELIVERY',unpaid).expect(200);
  await admin.put(path+'/assign').set(retail).send({user_id:null}).expect(409);
  expect((await queue('OUT')).rows).toMatchObject([{id,state:'ACCEPTED',same_trip_deliveries:[
    {order_id:ready,paired:1,status:'READY'},{order_id:unpaid,paired:1,status:'READY'},
  ]}]);

  const handOver=(orderId:number)=>driver.post(orderPath(orderId)+'/deliver').set(retail).send({returnedCount:3}).expect(200);
  await handOver(ready);
  expect((await queue()).rows[0]).toMatchObject({state:'ACCEPTED',pickup_collected_at:null});
  await settings({sign_dropoff:true});
  await act('COLLECT').expect(409);
  const accepted=(await a.get(me).expect(200)).body.rows.find((r:{id:number})=>r.id===id);
  expect(accepted.collection_key).toBeTruthy();
  expect((await queue()).rows[0].collection_key).toBeUndefined();
  const code=confirmCode(accepted.collection_key,id,'DROPOFF',Math.floor(Date.now()/30000));
  await driver.post(path).set(retail).send({action:'COLLECT',code}).expect(200);
  expect((await a.get(me).expect(200)).body.rows.find((r:{id:number})=>r.id===id).collection_key).toBeUndefined();
  await settings({sign_dropoff:false});
  await a.post(me+'/bookings/'+id).set(retail).send({action:'CANCEL'}).expect(409);
  expect((await driver.get(orderPath(unpaid)).set(retail).expect(200)).body.status).toBe('READY');
  const {body:received}=await admin.post(counter+'/orders').set(retail).send({...person,bookingId:id,
    items:[{serviceId,weightKg:1,clothesCount:3}],paymentMode:'CASH',paidNow:false}).expect(201);
  expect(received.delivery_state).toBe('LINKED');
  expect((await queue('OUT')).rows).toMatchObject([{order_id:unpaid,state:'DISPATCHED'}]);
  await handOver(unpaid);
  expect((await queue('OUT')).rows).toEqual([]);
  for(const remaining of [washing,received.id,other,differentDestination]){
    await admin.post(orderPath(remaining)+'/cancel').set(retail).send({reason:'Test order cleanup'}).expect(200);
  }
});

it('checks customer IDs and protects staff escalation and account lifecycle',async()=>{
  const staff=request.agent(app);
  await db.run("INSERT INTO staff_workspaces(user_id,workspace_id) SELECT id,2 FROM users WHERE login_id='STAFF1'");
  await signInStaff(staff, 'STAFF1');
  const qr=(await a.get('/api/me/retail/qr').expect(200)).body;
  await student.get('/api/me/retail/qr').expect(403);
  const scan=(code:string)=>staff.post('/api/ops/retail/scan').set(retail).send({code});
  await scan(qr.code+'X').expect(400);
  expect((await scan(qr.code).expect(200)).body.user_id).toBe(customerId);
  const path='/api/ops/customers/'+customerId;
  const act=(action:string,agent=staff)=>agent.post(path+'/support').set(retail).send({action,note:'Help with account'});
  await act('RESET').expect(403);
  await act('REQUEST').expect(200);
  expect((await admin.get('/api/ops/retail/support').set(retail)).body.rows[0].user_id).toBe(customerId);
  await act('RESOLVE',admin).expect(200);
  await settings({retail_support:true});
  await act('HOLD').expect(200);
  await scan(qr.code).expect(409);
  await a.get('/api/me/home').expect(401);
  await act('RESTORE').expect(200);
  const reset=await act('RESET').expect(200);
  const logged=await a.post('/api/auth/login').set(retail).send({loginId:person.mobile,password:reset.body.password}).expect(200);
  expect(logged.body.user.must_change_password).toBe(true);
  expect((await admin.get(path).set(retail)).body.logins).toBe(1);
  await act('DELETE').expect(403);
  await act('DELETE',admin).expect(200);
  await admin.get(path).set(retail).expect(404);
  expect((await db.get('SELECT mobile FROM orders WHERE student_id=?',[customerId]))?.mobile).toBeNull();
});

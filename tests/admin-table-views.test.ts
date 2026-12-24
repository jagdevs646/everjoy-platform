import request from 'supertest';
import {afterAll,beforeAll,expect,it} from 'vitest';
import {createApp} from '../apps/api/app.js';
import {db} from '../apps/api/db.js';
import {counterAvailability} from '../apps/api/counter-hours.js';
import {defaultCampus,inWorkspace} from '../apps/api/workspace-context.js';
import {signInAdmin} from './sign-in.js';

const app=await createApp({demo:true});
const admin=request.agent(app);
const campus={'x-ej':'1','x-ej-workspace':'1'};
const retail={'x-ej':'1','x-ej-workspace':'2'};
beforeAll(async()=>{await signInAdmin(admin);});
afterAll(()=>db.close());

const equals=(key:string,value:string)=>JSON.stringify({filters:{[key]:{mode:'equals',value}}});

it('sorts the full Orders and Students result before taking a page',async()=>{
  for(const [path,key,field] of [['/api/ops/orders','order','order_no'],['/api/ops/students','name','name']] as const){
    const result=(direction:'asc'|'desc',offset=0)=>admin.get(path).set(campus).query({
      limit:1,offset,columns:JSON.stringify({filters:{},sort:{key,direction}}),
    }).expect(200);
    const ascending=(await result('asc')).body;
    const descending=(await result('desc')).body;
    expect(ascending.total).toBeGreaterThan(2);
    expect(ascending.rows[0][field]).not.toBe(descending.rows[0][field]);
    expect((await result('asc',ascending.total-1)).body.rows[0].id).toBe(descending.rows[0].id);
    const name=descending.rows[0][field];
    const filtered=await admin.get(path).set(campus).query({limit:1,columns:equals(key,name)}).expect(200);
    expect(filtered.body.rows[0][field]).toBe(name);
  }
});

it('uses column filters for campus bulk selection and keeps workspace results separate',async()=>{
  const {body:{rows}}=await admin.get('/api/ops/students').set(campus).query({limit:1}).expect(200);
  const columns=equals('card',rows[0].id_card_no);
  const result=await admin.get('/api/ops/students').set(campus).query({selection:'MATCHING',columns}).expect(200);
  expect(result.body.ids).toEqual([rows[0].id]);
  const order=(await admin.get('/api/ops/orders').set(campus).query({limit:1}).expect(200)).body.rows[0];
  const other=await admin.get('/api/ops/orders').set(retail).query({columns:equals('order',order.order_no)}).expect(200);
  expect(other.body.total).toBe(0);
  await admin.get('/api/ops/orders').set(campus).query({columns:equals('unknown-column','value')}).expect(400);
});

it('saves independent weekly hours and overrides for Campus and Retail',async()=>{
  const until=new Date(Date.now()+3600000).toISOString();
  const closed=await admin.put('/api/admin/settings').set(campus).send({
    store_hours_enabled:true,store_open:'09:00',store_close:'17:00',store_days:[1,2,3],
    store_override:{state:'CLOSED',until},
  }).expect(200);
  expect(closed.body.counter_availability).toMatchObject({scheduled:true,open:false,override:{state:'CLOSED',until}});
  const opened=await admin.put('/api/admin/settings').set(retail).send({
    store_open:'10:00',store_close:'20:00',store_days:[4,5],store_override:{state:'OPEN',until},
  }).expect(200);
  expect(opened.body.counter_availability).toMatchObject({scheduled:true,open:true,override:{state:'OPEN',until}});
  const saved=await admin.get('/api/admin/settings').set(campus).expect(200);
  expect(saved.body).toMatchObject({store_open:'09:00',store_days:[1,2,3],store_override:{state:'CLOSED',until}});
  const {body:{rows}}=await admin.get('/api/admin/workspaces').set(campus).expect(200);
  expect(rows.find((row:{id:number})=>row.id===1).counter_availability.open).toBe(false);
  expect(rows.find((row:{id:number})=>row.id===2).counter_availability.open).toBe(true);
  const cleared=await admin.put('/api/admin/settings').set(campus).send({store_override:null}).expect(200);
  expect(cleared.body.counter_availability.override).toBeNull();
  expect(cleared.body.store_open).toBe('09:00');
});

it('honors the local schedule again when a closure override expires',()=>{
  const until='2026-12-21T05:00:00.000Z';
  const settings={
    store_hours_enabled:true,store_open:'09:00',store_close:'17:00',store_days:[1],
    store_override:{state:'CLOSED' as const,until},
  };
  inWorkspace({...defaultCampus,timezone:'Asia/Kolkata'},()=>{
    expect(counterAvailability(settings,new Date('2026-12-21T04:30:00Z'))).toMatchObject({open:false,opensAt:until});
    expect(counterAvailability(settings,new Date('2026-12-21T05:00:00Z'))).toMatchObject({open:true,override:null});
    expect(counterAvailability(settings,new Date('2026-12-21T11:30:00Z'))).toMatchObject({open:false,opensAt:'2026-12-28T03:30:00.000Z'});
  });
});

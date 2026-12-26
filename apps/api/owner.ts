import {Router} from 'express';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {z} from 'zod';
import {db} from './db.js';
import {isSuper} from './access.js';
import {type AuthedRequest,requireRole} from './auth.js';
import {HttpError,monthKey,nowIso,parse} from './util.js';
import {month,previous,profile,report,terms,type Business,type Receipt,type Report} from '../../packages/shared/network.js';

export async function migrateOwner(){
  await db.driver.script(`
    CREATE TABLE IF NOT EXISTS network_businesses (
      id TEXT PRIMARY KEY, label TEXT UNIQUE NOT NULL, profile TEXT NOT NULL, digest TEXT UNIQUE, last_seen TEXT
    );
    CREATE TABLE IF NOT EXISTS network_reports (
      business TEXT REFERENCES network_businesses(id), period TEXT NOT NULL,
      generated TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(business,period)
    );
    CREATE TABLE IF NOT EXISTS network_reductions (
      business TEXT REFERENCES network_businesses(id), period TEXT NOT NULL,
      reductions INTEGER NOT NULL, PRIMARY KEY(business,period)
    );
    CREATE TABLE IF NOT EXISTS network_terms (
      business TEXT REFERENCES network_businesses(id), period TEXT NOT NULL, plan TEXT NOT NULL, PRIMARY KEY(business,period)
    );
    CREATE TABLE IF NOT EXISTS network_receipts (
      id TEXT PRIMARY KEY, business TEXT REFERENCES network_businesses(id), period TEXT NOT NULL,
      amount BIGINT NOT NULL, reference TEXT NOT NULL UNIQUE, at TEXT NOT NULL, voided TEXT
    );
    CREATE TABLE IF NOT EXISTS network_reviews (
      business TEXT REFERENCES network_businesses(id), period TEXT NOT NULL, state TEXT NOT NULL,
      note TEXT NOT NULL, reviewed TEXT NOT NULL, PRIMARY KEY(business,period)
    );
    CREATE TABLE IF NOT EXISTS network_log (
      id TEXT PRIMARY KEY,business TEXT NOT NULL, actor INTEGER NOT NULL, at TEXT NOT NULL, event TEXT NOT NULL
    );
  `);
  await db.run("INSERT INTO schema_versions(name) VALUES ('network-owner-v1') ON CONFLICT(name) DO NOTHING");
}
const digest=(token:string)=>createHash('sha256').update(token).digest('hex');
const key=()=>randomBytes(32).toString('hex');
const lock=()=>db.dialect==='postgres'?' FOR UPDATE':'';
const missing=()=>new HttpError(404,'Business not found.');
function log(req:AuthedRequest,id:string,event:string){
  return db.run('INSERT INTO network_log(id,business,actor,at,event) VALUES (?,?,?,?,?)',[randomUUID(),id,req.user.id,nowIso(),event]);
}
export const owner=Router();
owner.post('/report',async(req,res)=>{
  const token=req.get('X-Business-Key')||'';
  if(!/^[a-f0-9]{64}$/.test(token)) throw new HttpError(401,'Invalid connection.');
  await db.tx(async()=>{
    const row=await db.get<{id:string}>('SELECT id FROM network_businesses WHERE digest=?'+lock(),[digest(token)]);
    if(!row) throw new HttpError(401,'Invalid connection.');
    const reports=parse(z.array(report).min(1).max(2),req.body);
    const current=monthKey();
    for(const item of reports){
      if(![current,previous(current)].includes(item.month)||Math.abs(Date.parse(item.generated)-Date.now())>600000)
        throw new HttpError(400,'Check reporting month and server time.');
      const before=await db.get<{generated:string;payload:string}>('SELECT generated,payload FROM network_reports WHERE business=? AND period=?',[row.id,item.month]);
      if(before && Date.parse(before.generated)>=Date.parse(item.generated))continue;
      if(before){
        const prior:Report=JSON.parse(before.payload);
        const drops=item.orders<prior.orders||item.paid<prior.paid;
        const newFailure=item.usage.some(m=>!['Web','App'].includes(m.kind)&&m.total>(prior.usage.find(x=>x.kind===m.kind&&x.portal===m.portal)?.total??0));
        if(drops){
          await db.run(`INSERT INTO network_reductions(business,period,reductions) VALUES (?,?,1)
            ON CONFLICT(business,period) DO UPDATE SET reductions=network_reductions.reductions+1`,[row.id,item.month]);
          const message=`${item.month} report changed · Orders ${prior.orders} → ${item.orders} · Paid ₹${prior.paid/100} → ₹${item.paid/100}`;
          await db.run('INSERT INTO network_log(id,business,actor,at,event) VALUES (?,?,0,?,?)',[randomUUID(),row.id,nowIso(),message]);
        }
        if(drops||newFailure||item.late>prior.late||item.complaints>prior.complaints||item.shiftGap>prior.shiftGap)
          await db.run("UPDATE network_reviews SET state='Open' WHERE business=? AND period=? AND state='Resolved'",[row.id,item.month]);
      }
      await db.run(`INSERT INTO network_reports (business,period,generated,payload) VALUES (?,?,?,?)
        ON CONFLICT(business,period) DO UPDATE SET generated=excluded.generated,payload=excluded.payload`,[row.id,item.month,item.generated,JSON.stringify(item)]);
    }
    if(reports.some(r=>r.month===current))
      await db.run('UPDATE network_businesses SET last_seen=? WHERE id=?',[nowIso(),row.id]);
  });
  res.json({ok:true});
});
owner.use(requireRole('ADMIN'),(req,_res,next)=>{
  const u=(req as AuthedRequest).user;
  if(!isSuper(u)||u.login_id!=='ADMIN') throw new HttpError(403,'Only the platform owner has access.');
  next();
});
owner.get('/',async(req,res)=>{
  const current=monthKey(), period=parse(month,req.query.month??current);
  const data=await db.all<{id:string;profile:string;reductions:number;enabled:number;last_seen:string|null;payload:string|null;prior:string|null;plan:string|null;note:string;state:string;reviewed:string|null}>(`
    SELECT b.id,b.profile,CASE WHEN b.digest IS NULL THEN 0 ELSE 1 END AS enabled,b.last_seen,
      r.payload,p.payload AS prior,d.reductions,v.note,v.state,v.reviewed,
      (SELECT t.plan FROM network_terms t WHERE t.business=b.id AND t.period<=? ORDER BY t.period DESC LIMIT 1) AS plan
    FROM network_businesses b
    LEFT JOIN network_reports r ON b.id=r.business AND r.period=?
    LEFT JOIN network_reports p ON b.id=p.business AND p.period=?
    LEFT JOIN network_reductions d ON d.business=b.id AND d.period=r.period
    LEFT JOIN network_reviews v ON b.id=v.business AND v.period=?
    ORDER BY b.label`,[period,period,previous(period),period]);
  const receipts=await db.all<Receipt & {business:string}>('SELECT id,business,amount,reference,at,voided FROM network_receipts WHERE period=? ORDER BY at DESC',[period]);
  const rows:Business[]=data.map(d=>({...JSON.parse(d.profile),id:d.id,reductions:d.reductions??0,enabled:!!d.enabled,last:d.last_seen,
    report:d.payload&&JSON.parse(d.payload),prior:d.prior&&JSON.parse(d.prior),plan:d.plan&&JSON.parse(d.plan),
    receipts:receipts.filter(p=>p.business===d.id).map(p=>({...p,amount:Number(p.amount)})),
    state:d.state||'Open',note:d.note||'',reviewed:d.reviewed}));
  res.json({rows,current,month:period});
});
owner.get('/:id/log',async(req,res)=>{
  res.json(await db.all('SELECT at,event FROM network_log WHERE business=? ORDER BY at DESC LIMIT 100',[req.params.id]));
});
owner.post('/',async(req,res)=>{
  const data=parse(profile,req.body),id=randomUUID(),token=key();
  await db.tx(async()=>{
    const result=await db.get('INSERT INTO network_businesses(id,label,profile,digest) VALUES (?,?,?,?) ON CONFLICT(label) DO NOTHING RETURNING id',
      [id,data.name.toLowerCase(),JSON.stringify(data),digest(token)]);
    if(!result) throw new HttpError(409,'That business name is already registered.');
    await log(req as AuthedRequest,id,'Business added');
  });
  res.json({id,token});
});
const action=z.discriminatedUnion('type',[
  z.object({type:z.literal('profile'),data:profile}),
  z.object({type:z.literal('rotate')}),z.object({type:z.literal('disconnect')}),
  z.object({type:z.literal('terms'),month,data:terms}),
  z.object({type:z.literal('receipt'),month,amount:z.int().positive().max(1e12),reference:z.string().trim().min(2).max(100).toUpperCase()}),
  z.object({type:z.literal('void'),id:z.uuid()}),
  z.object({type:z.literal('review'),month,state:z.enum(['Open','Investigating','Resolved']),note:z.string().trim().max(1000)})
]);
owner.post('/:id',async(req,res)=>{
  const id=parse(z.uuid(),req.params.id),a=parse(action,req.body);
  const token=a.type==='rotate'?key():undefined;
  await db.tx(async()=>{
    if(!await db.get('SELECT id FROM network_businesses WHERE id=?'+lock(),[id])) throw missing();
    let event:string;
    if(a.type==='profile'){
      await db.run('UPDATE network_businesses SET label=?,profile=? WHERE id=?',[a.data.name.toLowerCase(),JSON.stringify(a.data),id]);
      event='Business details updated';
    }else if(a.type==='rotate'||a.type==='disconnect'){
      await db.run('UPDATE network_businesses SET digest=?,last_seen=NULL WHERE id=?',[token?digest(token):null,id]);
      event=token?'Connection key replaced':'Connection disabled';
    }else if(a.type==='terms'){
      await db.run(`INSERT INTO network_terms(business,period,plan) VALUES (?,?,?) ON CONFLICT(business,period) DO UPDATE SET plan=excluded.plan`,[id,a.month,JSON.stringify(a.data)]);
      event=`Terms from ${a.month} · ₹${a.data.base/100} + ₹${a.data.perOrder/100}/order + ${a.data.bps/100}%`;
    }else if(a.type==='receipt'){
      const result=await db.get(`INSERT INTO network_receipts(id,business,period,amount,reference,at) VALUES (?,?,?,?,?,?) ON CONFLICT(reference) DO NOTHING RETURNING id`,[randomUUID(),id,a.month,a.amount,a.reference,nowIso()]);
      if(!result) throw new HttpError(409,'This payment reference is already recorded.');
      event=`Payment for ${a.month} · ₹${a.amount/100} · ${a.reference}`;
    }else if(a.type==='void'){
      const r=await db.get<{reference:string}>('UPDATE network_receipts SET voided=? WHERE business=? AND id=? AND voided IS NULL RETURNING reference',[nowIso(),id,a.id]);
      if(!r) throw new HttpError(409,'Payment unavailable.');
      event='Payment voided · '+r.reference;
    }else{
      await db.run(`INSERT INTO network_reviews(business,period,state,note,reviewed) VALUES (?,?,?,?,?)
        ON CONFLICT(business,period) DO UPDATE SET state=excluded.state,note=excluded.note,reviewed=excluded.reviewed`,[id,a.month,a.state,a.note,nowIso()]);
      event=a.month+' review · '+a.state+' · '+a.note;
    }
    await log(req as unknown as AuthedRequest,id,event);
  });
  res.json({token});
});

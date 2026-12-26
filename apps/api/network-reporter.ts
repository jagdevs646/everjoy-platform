import type {Router} from 'express';
import {z} from 'zod';
import {readFileSync} from 'node:fs';
import {db} from './db.js';
import {type AuthedRequest,hit,overLimit,requireRole} from './auth.js';
import {HttpError,monthKey,nowIso,parse} from './util.js';
import {previous,report,usage,type Report} from '../../packages/shared/network.js';

const version=JSON.parse(readFileSync(new URL('../../package.json',import.meta.url),'utf8')).version;
export const reporting=()=>!!process.env.NETWORK_KEY && !!process.env.NETWORK_ORIGIN;
export async function setupReporting(){
  if(!process.env.NETWORK_KEY&&!process.env.NETWORK_ORIGIN)return;
  const url=URL.parse(process.env.NETWORK_ORIGIN||'');
  if(!url||url.origin!==process.env.NETWORK_ORIGIN||!(/^[0-9a-f]{64}$/.test(process.env.NETWORK_KEY||''))||
    (url.protocol!=='https:'&&!(process.env.NODE_ENV!=='production'&&url.protocol==='http:'&&['localhost','127.0.0.1'].includes(url.hostname))))
    throw Error('Use a private NETWORK_KEY and an HTTPS NETWORK_ORIGIN without a trailing slash.');
  await db.run(`CREATE TABLE IF NOT EXISTS network_usage(
    period TEXT, portal TEXT, kind TEXT, total INTEGER NOT NULL, last_at TEXT NOT NULL, PRIMARY KEY(period,portal,kind))`);
}
type Metric=Report['usage'][number];
async function increment(portal:Metric['portal'],kind:Metric['kind'],total:number){
  if(!total)return;
  await db.run(`INSERT INTO network_usage(period,portal,kind,total,last_at) VALUES(?,?,?,?,?)
    ON CONFLICT(period,portal,kind) DO UPDATE SET total=network_usage.total+excluded.total,last_at=excluded.last_at`,
    [monthKey(),portal,kind,total,nowIso()]);
}
export function observe(api:Router){
  api.use((req,res,next)=>{
    const u=(req as AuthedRequest).user;
    const login=req.path.startsWith('/auth/');
    if(!u&&!login)return next();
    const portal=!u ? (req.body?.portal==='admin'?'Admin':req.get('X-EJ-Portal')==='staff'?'Staff':'Customer') : u.role==='STUDENT'?'Customer':u.role==='ADMIN'&&req.get('X-EJ-Portal')!=='staff'?'Admin':'Staff';
    res.locals.portal=portal;
    res.once('finish',()=>{
      // Classify only. Never persist or send a URL, identity, error text or request body.
      if(req.path==='/network-usage')return;
      let failure:Metric['kind']|undefined;
      if(res.statusCode===429)failure='Rate limit';
      else if(res.statusCode===403&&u)failure='Access denied';
      else if(res.statusCode>=500){
        const path=req.originalUrl.split('?')[0];
        if(login)failure='Sign-in failure';
        else if(/payment|invoice|billing|shift-close/.test(path))failure='Payment failure';
        else if(/delivery|booking|trip/.test(path))failure='Delivery failure';
        else if(/file|photo|upload/.test(path))failure='File failure';
        else if(/order|pickup/.test(path))failure='Order failure';
        else if(/student|customer|profile/.test(path))failure='Account failure';
        else failure='Server failure';
      }
      if(failure)void increment(portal,failure,1).catch(()=>{});
    });
    next();
  });
  const errors=z.int().min(0).max(20);
  api.post('/network-usage',requireRole('STUDENT','STAFF','ADMIN'),async(req,res)=>{
    const key='usage:'+(req as AuthedRequest).user.id;
    if(overLimit(key,12))throw new HttpError(429,'Too many samples.');
    hit(key,60000);
    const b=parse(z.strictObject({seconds:z.int().min(0).max(60),app:z.boolean(),screen:errors,script:errors,network:errors}),req.body);
    const portal=res.locals.portal;
    await increment(portal,b.app?'App':'Web',b.seconds);
    await increment(portal,'Screen error',b.screen);
    await increment(portal,'Script error',b.script);
    await increment(portal,'Network failure',b.network);
    res.json({ok:true});
  });
}
export async function snapshot(period:string):Promise<Report>{
  const totals=await db.get<Record<string,number>>(`SELECT
    (SELECT COUNT(*) FROM workspaces WHERE deleted_at IS NULL) AS locations,
    (SELECT COUNT(*) FROM users u JOIN workspaces w ON w.id=u.workspace_id
      LEFT JOIN students s ON s.user_id=u.id WHERE w.deleted_at IS NULL AND u.active=1 AND u.role='STUDENT'
      AND (u.account_type='CUSTOMER' OR (s.status='ACTIVE' AND s.left_at IS NULL AND s.claimable=0 AND s.kind!='WALKIN'))) AS customers,
    (SELECT COUNT(*) FROM orders WHERE status IN ('RECEIVED','WASHING') AND expected_at<?) AS late,
    (SELECT COUNT(*) FROM orders WHERE status='READY') AS ready,
    (SELECT COUNT(*) FROM complaints WHERE status!='RESOLVED') AS complaints,
    (SELECT COALESCE(SUM(COALESCE(byte_size,length(data))),0) FROM files) AS bytes,
    ${db.dialect==='postgres'?'pg_database_size(current_database())':'(SELECT page_count FROM pragma_page_count)*(SELECT page_size FROM pragma_page_size)'} AS storage`,[nowIso()]);
  const rows=await db.all<Record<string,number>>(`SELECT substr(day_key,9,2) AS d,
    SUM(CASE WHEN status!='CANCELLED' THEN 1 ELSE 0 END) AS orders,
    SUM(CASE WHEN status='CANCELLED' THEN 1 ELSE 0 END) AS cancelled,
    SUM(CASE WHEN status!='CANCELLED' AND payment_status='PAID' THEN amount ELSE 0 END) AS paid,
    SUM(CASE WHEN status!='CANCELLED' THEN amount ELSE 0 END) AS billed,
    SUM(CASE WHEN status!='CANCELLED' AND payment_status='WAIVED' THEN amount ELSE 0 END) AS waived
    FROM orders WHERE month_key=? GROUP BY day_key ORDER BY day_key`,[period]);
  const shifts=await db.get<{n:number;gap:number}>(`SELECT COUNT(*) AS n,
    COALESCE(SUM(ABS(counted-(opening+cash_in-cash_out+recorded_cash))+ABS(verified_upi-recorded_upi)),0) AS gap
    FROM shift_closes WHERE state='ACCEPTED' AND substr(to_at,1,7)=?`,[period]);
  const metrics=await db.all<Metric>('SELECT portal,kind,total,last_at AS last FROM network_usage WHERE period=?',[period]);
  const sum=(field:string,scale=1)=>rows.reduce((n,r)=>n+Math.round(Number(r[field])*scale),0);
  return report.parse({month:period,generated:nowIso(),version,engine:db.dialect==='postgres'?'PostgreSQL':'SQLite',
    databaseBytes:Number(totals!.storage),filesBytes:Number(totals!.bytes),locations:Number(totals!.locations),
    customers:Number(totals!.customers),late:Number(totals!.late),ready:Number(totals!.ready),complaints:Number(totals!.complaints),
    orders:sum('orders'),cancelled:sum('cancelled'),paid:sum('paid',100),billed:sum('billed',100),waived:sum('waived',100),
    shifts:Number(shifts!.n),shiftGap:Math.round(Number(shifts!.gap)*100),usage:metrics.map(m=>usage.parse(m)),
    days:rows.map(r=>({day:Number(r.d),orders:Number(r.orders),paid:Math.round(Number(r.paid)*100)}))});
}
export function startReporting(){
  if(!reporting())return;
  let busy=false;
  async function send(){
    if(busy)return;
    busy=true;
    try{
      const current=monthKey();
      const batch=[await snapshot(current),await snapshot(previous(current))];
      const result=await fetch(process.env.NETWORK_ORIGIN+'/api/owner/report',{
        method:'POST',headers:{'X-EJ':'1','Content-Type':'application/json','X-Business-Key':process.env.NETWORK_KEY!},
        body:JSON.stringify(batch),redirect:'error',signal:AbortSignal.timeout(15000)
      });
      if(!result.ok)throw Error();
    }catch{console.error('Owner report failed. Check connection settings. Retrying in five minutes.');}
    finally{busy=false;}
  }
  void send();
  setInterval(send,300000).unref();
}

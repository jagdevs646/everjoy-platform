import {z} from 'zod';

export const month = z.string().regex(/^20\d\d-(0[1-9]|1[012])$/);
export function previous(value:string) {
  const [y,m]=value.split('-').map(Number);
  return new Date(Date.UTC(y,m-2,1)).toISOString().slice(0,7);
}
const count=z.int().min(0).max(1e9);
const money=z.int().min(0).max(1e12);
export const portals=['Customer','Staff','Admin'] as const;
export const metric=z.enum(['Web','App','Screen error','Script error','Network failure','Server failure',
  'Order failure','Payment failure','Delivery failure','Account failure','File failure','Sign-in failure','Access denied','Rate limit']);
export const usage=z.strictObject({portal:z.enum(portals),kind:metric,total:count,last:z.iso.datetime()});
export const report=z.strictObject({
  month, generated:z.iso.datetime(), engine:z.enum(['PostgreSQL','SQLite']), version:z.string().regex(/^[a-zA-Z0-9.-]{1,40}$/),
  databaseBytes:z.int().nonnegative(),filesBytes:z.int().nonnegative(),
  customers:count,locations:count,orders:count,cancelled:count,paid:money,billed:money,waived:money,
  late:count,ready:count,complaints:count,shiftGap:z.int().min(-1e12).max(1e12),shifts:count,
  days:z.array(z.strictObject({day:z.int().min(1).max(31),orders:count,paid:money})).max(31),
  usage:z.array(usage).max(42)
}).refine(r=>new Set(r.days.map(d=>d.day)).size===r.days.length &&
  r.days.reduce((n,d)=>n+d.orders,0)===r.orders && r.days.reduce((n,d)=>n+d.paid,0)===r.paid &&
  new Set(r.usage.map(x=>x.portal+x.kind)).size===r.usage.length && r.paid<=r.billed,
  'Report totals do not reconcile.');
export type Report=z.infer<typeof report>;
const link=z.union([z.literal(''),z.url({protocol:/^https$/}).max(300).refine(s=>{
  const u=new URL(s);return !u.username&&!u.password&&!u.search;
},'Use a public HTTPS link without credentials or query parameters.')]);
export const profile=z.strictObject({
  name:z.string().trim().min(1).max(90),city:z.string().trim().max(80),
  contact:z.string().trim().max(160),database:z.string().trim().max(100),
  customer:link,staff:link,admin:link,app:link,staffApp:link,adminApp:link
});
export type Profile=z.infer<typeof profile>;
export const terms=z.strictObject({base:count,perOrder:count.max(100000),bps:count.max(10000)});
export type Terms=z.infer<typeof terms>;
export function fees(plan:Terms,r:Report){
  return plan.base + plan.perOrder*r.orders + Math.round(r.paid*plan.bps/10000);
}
export type Receipt={id:string;amount:number;reference:string;at:string;voided:string|null};
export type Business=Profile & {
  id:string;enabled:boolean;reductions:number;last:string|null;report:Report|null;prior:Report|null;plan:Terms|null;
  receipts:Receipt[];note:string;state:string;reviewed:string|null;
};
export type Portfolio={month:string;current:string;rows:Business[]};

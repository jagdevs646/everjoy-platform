import {db,type Row} from './db.js';
import {HttpError} from './util.js';
import {workspaceId} from './workspace-context.js';

export async function migrateSlips(){
  const name='basket-progress-v1';
  await db.tx(async()=>{
    if(db.dialect==='postgres')await db.run('LOCK TABLE schema_versions IN EXCLUSIVE MODE');
    if(!await db.get('SELECT name FROM schema_versions WHERE name=?',[name])){
      for(const column of ['slip_status TEXT','slip_received TEXT','slip_delivered TEXT','slip_returned INTEGER']){
        await db.run('ALTER TABLE invoice_items ADD COLUMN '+column);
      }
      await db.run('ALTER TABLE confirm_requests ADD COLUMN slip_tag TEXT');
      await db.run('INSERT INTO schema_versions(name) VALUES (?)',[name]);
    }
    const groupVersion = 'basket-handover-selection-v1';
    if(!await db.get('SELECT name FROM schema_versions WHERE name=?',[groupVersion])){
      await db.run('ALTER TABLE confirm_requests ADD COLUMN slip_tags_json TEXT');
      await db.run('INSERT INTO schema_versions(name) VALUES (?)',[groupVersion]);
    }
  });
}

export type Slip={tag:string;status:string;services:string;count:number;weight:number;received:boolean;returned:number|null};
// Existing orders inherit the parent state until a basket is moved independently.
// The invoice itself is immutable. Lines without a separate card use the primary card.
export async function attachSlips(rows:Row[]){
  const ids=rows.filter(r=>r.basket_cards).map(r=>r.id);
  if(!ids.length)return;
  const groups=new Map<number,Slip[]>();
  for(let i=0;i<ids.length;i+=400){
    const batch=ids.slice(i,i+400);
    const lines=await db.all(`SELECT i.order_id,COALESCE(i.tag_no,o.tag_no) AS card,i.service_name,i.garment,i.clothes_count,i.weight_kg,
      CASE WHEN o.status IN ('CANCELLED','DELIVERED') THEN o.status ELSE COALESCE(i.slip_status,o.status) END AS stage,
      i.slip_returned,i.slip_received,o.dropoff_needed,o.dropoff_ack
      FROM invoice_items i JOIN orders o ON o.id=i.order_id WHERE i.order_id IN (${batch.map(()=>'?').join(',')}) ORDER BY i.order_id,i.line_no`,batch);
    for(const line of lines){
      const list=groups.get(line.order_id)??[];
      groups.set(line.order_id,list);
      let slip=list.find(s=>s.tag===line.card);
      if(!slip){
        slip={tag:line.card,status:line.stage,services:'',weight:0,count:0,returned:line.slip_returned,
          received:!!line.slip_received||!line.dropoff_needed||!!line.dropoff_ack&&line.dropoff_ack!=='DISPUTED'};
        list.push(slip);
      }
      slip.count+=line.clothes_count;
      slip.weight=Math.round((slip.weight+line.weight_kg)*100)/100;
      slip.services+=[slip.services?', ':'',line.service_name,line.garment?' · '+line.garment:''].join('');
    }
  }
  for(const r of rows)if(groups.has(r.id))r.slips=groups.get(r.id);
}
export async function slipsFor(id:number){
  const row={id,basket_cards:true,slips:[] as Slip[]};
  await attachSlips([row]);
  return row.slips;
}
export type BasketSelection = string | string[] | null | undefined;

export function requestBasketSelection(request: {slip_tag?: string | null; slip_tags_json?: string | null}): BasketSelection {
  return request.slip_tags_json ? JSON.parse(request.slip_tags_json) as string[] : request.slip_tag;
}

export async function chooseSlips(id:number,kind:'DROPOFF'|'PICKUP',selection?:BasketSelection){
  const slips=await slipsFor(id);
  const remaining=slips.filter(s=>kind==='DROPOFF'?!s.received:s.status!=='DELIVERED');
  const tags = typeof selection === 'string' ? [selection] : selection;
  const selected=tags ? remaining.filter(s=>tags.includes(s.tag)) : remaining;
  if(!selected.length || (tags && selected.length !== tags.length))
    throw new HttpError(409,'Some selected baskets are unavailable or already confirmed. Refresh the order.');
  if(kind==='PICKUP' && selected.some(s=>s.status!=='READY') && (tags||new Set(slips.map(s=>s.status)).size>1))
    throw new HttpError(409,'Select a ready basket or wait until all remaining baskets are ready.');
  return {selected,partial:selected.length<remaining.length,hasPrevious:remaining.length<slips.length};
}
export function scoped<T extends {clothes_count:number;weight_kg:number;service_name:string|null;tag_no:string|null}>(o:T,selected:Slip[]){
  return {...o,clothes_count:selected.reduce((n,s)=>n+s.count,0),weight_kg:selected.reduce((n,s)=>n+s.weight,0),
    tag_no:selected[0].tag,basket_cards:selected.map(s=>s.tag).join(', '),service_name:selected.map(s=>s.services).join(', ')};
}
export async function scopedSign<T extends Parameters<typeof scoped>[0] & {id:number;basket_cards?:string|null}>(o:T,kind:'DROPOFF'|'PICKUP',selection?:BasketSelection){
  if(!o.basket_cards){
    if(selection)throw new HttpError(409,'This order has no separate baskets.');
    return o;
  }
  return scoped(o,(await chooseSlips(o.id,kind,selection)).selected);
}
export async function assertEditable(id:number){
  if(await db.get('SELECT 1 FROM invoice_items WHERE order_id=? AND (slip_delivered IS NOT NULL OR slip_received IS NOT NULL OR slip_status IS NOT NULL)',[id]))
    throw new HttpError(409,'Individual baskets have already been processed. Keep the original basket assignments and counts.');
}
// Caller holds the order lock. The least advanced outstanding basket drives order totals.
export async function rollup(id:number,at:string){
  const pending=(await slipsFor(id)).filter(s=>s.status!=='DELIVERED');
  if(!pending.length)return;
  const stage=['RECEIVED','WASHING','READY'].find(state=>pending.some(s=>s.status===state))!;
  await db.run(`UPDATE orders SET status=?,ready_at=?,updated_at=? WHERE workspace_id=? AND id=?`,[stage,stage==='READY'?at:null,at,workspaceId(),id]);
}
export async function moveSlips(id:number,tag:string|undefined,stage:string,parent:string,at:string){
  const wid=workspaceId();
  if(tag){
    const slip=(await slipsFor(id)).find(s=>s.tag===tag);
    if(!slip||slip.status==='DELIVERED')throw new HttpError(409,'Refresh the order. This basket cannot be moved.');
    if(slip.status===stage)return false;
    await db.run('UPDATE invoice_items SET slip_status=COALESCE(slip_status,?) WHERE workspace_id=? AND order_id=?',[parent,wid,id]);
    await db.run('UPDATE invoice_items SET slip_status=? WHERE workspace_id=? AND order_id=? AND COALESCE(tag_no,(SELECT tag_no FROM orders WHERE id=?))=?',[stage,wid,id,id,tag]);
    await rollup(id,at);
  }else{
    await db.run("UPDATE invoice_items SET slip_status=NULL WHERE workspace_id=? AND order_id=? AND slip_delivered IS NULL",[wid,id]);
    await db.run('UPDATE orders SET status=?,ready_at=?,updated_at=? WHERE workspace_id=? AND id=?',[stage,stage==='READY'?at:null,at,wid,id]);
  }
  await db.run("DELETE FROM confirm_requests WHERE workspace_id=? AND order_id=? AND kind='PICKUP'",[wid,id]);
  return true;
}

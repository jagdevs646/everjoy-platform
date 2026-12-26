import {useState,type FormEvent} from 'react';
import {api} from '../../packages/web/api';
import {monthYear,useFormAction,useLoad} from '../../packages/web/lib';
import {Button,Sheet,ErrorNote} from '../../packages/web/ui';
import {portals,type Business,type Profile,type Report} from '../../packages/shared/network';
import {alerts,cash,date,errors,expected,hours,links,num,received,size,status,sum} from './metrics';

const tabs=['Overview','Connection','Issues','Fees','Details','History'] as const;
export type Tab=typeof tabs[number];
type Save=(body:unknown)=>Promise<boolean>;
type Props={business?:Business;month:string;tab:Tab;close:()=>void;reload:()=>Promise<void>};
export function BusinessSheet({business:b,month,tab,close,reload}:Props){
  const [view,select]=useState(tab);
  const [secret,key]=useState('');
  const {submit,busy,error,setError}=useFormAction();
  const save:Save=async body=>{
    const result=await submit(()=>api<{token?:string}>('/owner'+(b?'/'+b.id:''),{workspace:'',body}),'Saved');
    if(!result)return false;
    if(result.token)key(result.token);
    await reload();
    return true;
  };
  return <Sheet title={secret?'Connect reporting':b?.name||'Add business'} onClose={close} size="lg" className="nw-sheet">
    {secret?<div className="stack">
      <h3>Private reporting key</h3><p>Save this key now. It is shown once. Store it only on the business API server.</p>
      <label className="field">NETWORK_KEY<input readOnly value={secret} onFocus={e=>e.target.select()}/></label>
      <p>Set NETWORK_ORIGIN to the HTTPS origin of this owner site, without a trailing slash. Restart the business API. Its first report should appear within five minutes.</p>
      <Button tone="primary" onClick={close}>Done</Button>
    </div>:<>
      {b&&<><small>{monthYear(month)} · {status(b)}{b.report?' · Reported '+date(b.report.generated):' · No report'}</small>
        <div className="nw-tabs">{tabs.map(t=><button key={t} aria-pressed={t===view} onClick={()=>{select(t);setError('')}}>{t}</button>)}</div></>}
      {error&&<ErrorNote error={error}/>}
      <fieldset disabled={busy} className="nw-field">
        {view==='Details'&&<Details b={b} save={save}/>}
        {b&&view==='Overview'&&<Summary b={b}/>}
        {b&&view==='Connection'&&<Connection b={b} save={save} edit={()=>select('Details')}/>}
        {b&&view==='Fees'&&<Payments b={b} month={month} save={save}/>}
        {b&&view==='Issues'&&<Review b={b} month={month} save={save}/>}
        {b&&view==='History'&&<History id={b.id}/>}
      </fieldset>
    </>}
  </Sheet>
}
function History({id}:{id:string}){
  const log=useLoad(()=>api<{event:string;at:string}[]>('/owner/'+id+'/log'),[id]);
  return <div className="stack"><h3>Last 100 changes</h3>
    {log.error&&<ErrorNote error={log.error} retry={log.reload}/>}
    {log.data?.map((x,i)=><div className="nw-line" key={i}><b>{x.event}</b><small>{date(x.at)}</small></div>)}</div>
}
function Details({b,save}:{b?:Business;save:Save}){
  const fields={name:'Business name',city:'City',contact:'Support contact',database:'Database provider / label',...links};
  return <form className="stack" onSubmit={e=>{
    e.preventDefault();
    const data=Object.fromEntries(new FormData(e.currentTarget));
    void save(b?{type:'profile',data}:data);
  }}>
    <p>Use one connection per independent installation. Include public HTTPS links only. Never enter database credentials or private URLs.</p>
    <div className="nw-fields">{(Object.keys(fields) as (keyof Profile)[]).map(k=>
      <label className="field" key={k}>{fields[k]}{k==='name'?' *':''}
        <input type={k in links?'url':'text'} name={k} defaultValue={b?.[k]} required={k==='name'} placeholder={k in links?'https://':k==='database'?'e.g. Production PostgreSQL':''}/>
      </label>)}</div>
    <Button tone="primary" type="submit">{b?'Save details':'Create connection key'}</Button>
  </form>
}
function Facts({items}:{items:Record<string,string|number>}){
  return <dl className="nw-facts">{Object.entries(items).map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
}
function Summary({b}:{b:Business}){
  const r=b.report;
  return <div className="stack">
    <p>{[b.city,b.contact].filter(Boolean).join(' · ')||'Contact details not set'}</p>
    {r?<><Facts items={{'Paid sales':cash(r.paid),'Order value':cash(r.billed),'Waived':cash(r.waived),
      'Orders':num(r.orders),'Cancelled':num(r.cancelled),'Locations':r.locations,
      'Customers':num(r.customers),'Ready':r.ready,'Late':r.late,
      'Active hours':num(hours(r)),'Errors':errors(r),'Open complaints':r.complaints}}/>
      {b.prior&&<p>Previous month · {num(b.prior.orders)} orders · {cash(b.prior.paid)} paid sales</p>}
      <p>Paid sales count non-cancelled orders placed this month and marked paid at the last sync. Locations, customer accounts and open work reflect the latest snapshot.</p>
      <Usage r={r}/></>:<p>No report for this month. Check the Connection tab to set up reporting.</p>}
  </div>
}
function Usage({r}:{r:Report}){
  return <div className="stack"><h3>Portal activity</h3>
    {portals.map(portal=>{
      const entries=r.usage.filter(x=>x.portal===portal);
      const value=(kind:string)=>sum(entries,x=>x.kind===kind?x.total:0);
      return <div className="nw-usage" key={portal}>
        <b>{portal}</b><span>{entries.length?num(value('Web')/3600)+' h web · '+num(value('App')/3600)+' h app':'No samples'}</span>
        {entries.filter(x=>x.kind!=='Web'&&x.kind!=='App').map(u=><small className="nw-warn" key={u.kind}>{u.kind} × {u.total} · Last {date(u.last)}</small>)}
      </div>
    })}
    <small>Hours estimate focused, recently active sessions. Error counts include authenticated failures and retries. No customer messages or personal records are collected.</small>
  </div>
}
function Connection({b,save,edit}:{b:Business;save:Save;edit:()=>void}){
  const r=b.report;
  return <div className="stack">
    <Facts items={{'Connection':status(b),'Last sync':b.last?date(b.last):'Never','API version':r?.version||'—',
      'Engine':r?.engine||'—','Database size':r?size(r.databaseBytes):'—','Uploaded files':r?size(r.filesBytes):'—'}}/>
    <p>{b.database||'Database label not set'}. Files stored inside the database are included in its size.</p>
    {(Object.keys(links) as (keyof typeof links)[]).filter(k=>b[k]).map(k=><a className="nw-line" key={k} href={b[k]} target="_blank" rel="noreferrer">{links[k]} ↗ <span>{new URL(b[k]).host}</span></a>)}
    <Button onClick={edit}>Edit business links</Button>
    <p>Reports arrive every five minutes. A connection becomes stale after 15 minutes. Disabling reporting keeps its history and leaves the laundry running.</p>
    <div className="nw-actions"><Button onClick={()=>{if(confirm('Replace the key? The old connection will stop reporting immediately.'))void save({type:'rotate'})}}>{b.enabled?'Replace key':'Reconnect'}</Button>
      {b.enabled&&<Button tone="danger" onClick={()=>{if(confirm('Disable this reporting connection?'))void save({type:'disconnect'})}}>Disconnect</Button>}</div>
  </div>
}
function Review({b,month,save}:{b:Business;month:string;save:Save}){
  const r=b.report;
  return <div className="stack">
    <h3>Review signals</h3><p>{alerts(b).join(' · ')||'No current warnings'}</p>
    {r&&<><p>{r.shifts?cash(r.shiftGap)+' total absolute discrepancy across '+r.shifts+' accepted shifts.':'No accepted shift reconciliations.'} Check cash, UPI and settlement records before drawing conclusions.</p><Usage r={r}/></>}
    <form className="stack" onSubmit={e=>{e.preventDefault();void save({type:'review',month,...Object.fromEntries(new FormData(e.currentTarget))})}}>
      <label className="field">Monthly review<select name="state" defaultValue={b.state}>{['Open','Investigating','Resolved'].map(k=><option key={k}>{k}</option>)}</select></label>
      <label className="field">Internal notes<textarea name="note" defaultValue={b.note} maxLength={1000} rows={3}/></label>
      <Button tone="primary" type="submit">Save review</Button>
    </form>
  </div>
}
function Payments({b,month,save}:{b:Business;month:string;save:Save}){
  const due=expected(b),paid=received(b);
  const form=(e:FormEvent<HTMLFormElement>)=>{
    e.preventDefault();
    const fields=new FormData(e.currentTarget);
    const amount=(key:string)=>Math.round(Number(fields.get(key))*100);
    return {fields,amount};
  };
  return <div className="stack">
    <Facts items={{Expected:due===null?'—':cash(due),Received:cash(paid),Balance:due===null?'—':cash(due-paid)}}/>
    <form className="stack" onSubmit={e=>{
      const {amount}=form(e);
      if(confirm('Apply these rates from '+monthYear(month)+' until the next agreement?'))void save({type:'terms',month,data:{base:amount('base'),perOrder:amount('perOrder'),bps:amount('bps')}});
    }}>
      <h3>{b.plan?'Fee agreement':'Set fee agreement'} · {monthYear(month)}</h3>
      <div className="nw-fields">{(['base','perOrder','bps'] as const).map(k=>
        <label key={k} className="field">{{base:'Monthly fee (₹)',perOrder:'Per order (₹)',bps:'Paid sales (%)'}[k]}
          <input type="number" min="0" step=".01" max={k==='bps'?100:k==='perOrder'?1000:10000000} required name={k} defaultValue={(b.plan?.[k]??0)/100}/>
        </label>)}</div>
      <p>{b.report?num(b.report.orders)+' non-cancelled orders · '+cash(b.report.paid)+' paid sales.':'Missing report. Fees remain unconfirmed.'} All three charges are added. Enter zero for unused rates.</p>
      <Button type="submit">Save rates</Button>
    </form>
    <form className="stack" onSubmit={async e=>{
      const el=e.currentTarget,{amount,fields}=form(e);
      if(await save({type:'receipt',month,amount:amount('amount'),reference:fields.get('reference')}))el.reset();
    }}>
      <h3>Record a payment</h3><p>Check your bank statement first. This records a payment for {monthYear(month)} and does not charge the business.</p>
      <div className="nw-fields"><label className="field">Amount (₹)<input type="number" name="amount" required min=".01" step=".01"/></label>
        <label className="field">Bank reference<input name="reference" required minLength={2} maxLength={100}/></label></div>
      <Button tone="primary" type="submit">Record payment</Button>
    </form>
    {b.receipts.map(p=><div className="nw-line" key={p.id}><span>{p.reference} · {date(p.at)}</span><b>{cash(p.amount)}</b>
      {p.voided?'Voided':<Button size="sm" onClick={()=>{if(confirm('Void this payment? Its record will be retained.'))void save({type:'void',id:p.id})}}>Void</Button>}</div>)}
  </div>
}

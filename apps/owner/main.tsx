import {useState,type ReactNode} from 'react';
import {mount} from '../../packages/web/shell';
import {InternalLogin} from '../../packages/web/internal-login';
import {ThemePicker} from '../../packages/web/theme-picker';
import {api} from '../../packages/web/api';
import {useLoad,useRoute,monthYear} from '../../packages/web/lib';
import {Button,ErrorNote,Loading,Icon} from '../../packages/web/ui';
import {OfficeIntro,OpsMark,SymbolIcon} from '../admin/ops-shell';
import {type Business,type Portfolio,type Report} from '../../packages/shared/network';
import {alerts,cash,errors,expected,exportReport,hours,num,received,size,status,sum} from './metrics';
import {BusinessSheet,type Tab} from './business';
import '../admin/ops.css';
import './network.css';

function I({name}:{name:string}){
  const symbols={payments:'rupee',encrypted:'lock',hub:'database',request_quote:'list',account_balance_wallet:'card',savings:'rupee'} as const;
  if(Object.hasOwn(symbols,name))return <i aria-hidden="true" className="nw-svg"><Icon name={symbols[name as keyof typeof symbols]} size={18}/></i>;
  return <SymbolIcon name={name}/>;
}
const sections=[
  ['overview','Overview','home'],['businesses','Businesses','storefront'],
  ['connections','Connections','hub'],['issues','Issues','error_outline'],['billing','Platform fees','receipt_long']
];
function Owner({onSignOut}:{onSignOut:()=>void}){
  const [route]=useRoute();
  const section=sections.find(([key])=>key===route)??sections[0];
  const [period,setPeriod]=useState('');
  const [q,search]=useState('');
  const [filter,setFilter]=useState('');
  const [open,show]=useState<{id:string;tab:Tab}>();
  const load=useLoad(()=>api<Portfolio>('/owner'+(period?'?month='+period:''),{workspace:''}),[period],{every:60000});
  const data=load.data;
  const all=data?.rows??[];
  const issues=all.filter(b=>alerts(b).length && (b.state!=='Resolved'||status(b)==='Stale'));
  const rows=all.filter(b=>(!filter||status(b)===filter)&&[b.name,b.city,b.contact].join(' ').toLowerCase().includes(q.trim().toLowerCase()));
  const page=section[0];
  const tab:Tab=page==='billing'?'Fees':page==='issues'?'Issues':page==='connections'?'Connection':'Overview';
  function openRow(b:Business,view:Tab=tab){show({id:b.id,tab:view})}
  const add=()=>show({id:'',tab:'Details'});
  return <div className="nw">
    <header className="nw-top">
      <a className="ops-brand" href="#/overview"><OpsMark/>Everjoy Network</a>
      <div className="nw-tools"><ThemePicker/><span className="nw-owner"><I name="verified_user"/>Platform owner</span>
        <button aria-label="Sign out" title="Sign out" onClick={onSignOut}><I name="logout"/></button></div>
    </header>
    <nav className="nw-nav" aria-label="Network">
      <strong>Management</strong>
      {sections.map(([key,label,icon])=><a key={key} href={'#/'+key} aria-current={key===page?'page':undefined}
        onClick={()=>{setFilter('');search('')}}><I name={icon}/>{label}
        {key==='issues'&&issues.length>0&&<small>{issues.length}</small>}</a>)}
      <aside><I name="encrypted"/>Owner access only</aside>
    </nav>
    <main>
      <section className="nw-title nw-card">
        <div><small>Platform management</small><h1>{page==='overview'?'Network overview':section[1]}</h1></div>
        <div className="nw-actions">
          <input aria-label="Reporting month" type="month" min="2000-01" max={data?.current} value={period||data?.current||''}
            onChange={e=>{if(e.target.validity.valid)setPeriod(e.target.value)}}/>
          <button aria-label="Refresh" title="Refresh" className="nw-icon" onClick={load.reload}><I name="refresh"/></button>
          <Button tone="primary" icon="plus" onClick={add}>Add business</Button>
        </div>
      </section>
      {load.error&&<ErrorNote error={load.error} retry={load.reload}/>}
      {load.loading?<Loading/>:data&&<>
        {!all.length?<div className="nw-card nw-empty"><I name="storefront"/><h2>Connect your first laundry business</h2>
          <p>Register its websites and apps, then install a private reporting key on its server.</p>
          <Button onClick={add} tone="primary" icon="plus">Add business</Button></div>:<>
          {page==='overview'&&<Overview data={data} open={openRow}/>}
          {page==='billing'&&<Billing rows={rows}/>}
          <section className="nw-card nw-directory">
            <header><h2>{page==='overview'?'Businesses':page==='billing'?'Monthly reconciliation':page==='issues'?'Reviews':section[1]} <span>{rows.length}</span></h2>
              <div className="nw-actions">
                <label className="nw-search"><I name="search"/><input type="search" aria-label="Search businesses" placeholder="Search businesses" value={q} onChange={e=>search(e.target.value)}/></label>
                <select aria-label="Connection status" value={filter} onChange={e=>setFilter(e.target.value)}>
                  <option value="">All connections</option>{['Connected','Pending','Stale','Disabled'].map(s=><option key={s}>{s}</option>)}
                </select>
                <Button size="sm" icon="download" onClick={()=>exportReport(rows,data.month)}>CSV</Button>
              </div></header>
            {rows.length?<Directory key={page} page={page} rows={rows} open={openRow}/>:<p>No matching businesses.</p>}
          </section>
          <p className="nw-help">Figures use reports for {monthYear(data.month)}. A dash means data is unavailable. Connections reflect the latest check-in.</p>
        </>}
        {open&&<BusinessSheet key={open.id} business={all.find(b=>b.id===open.id)} month={data.month} tab={open.tab} close={()=>show(undefined)} reload={load.reload}/>}
      </>}
    </main>
  </div>
}
function Stat({label,value,detail,icon}:{label:string;value:string;detail:string;icon:string}){
  return <div className="nw-card nw-stat"><div><span>{label}</span><I name={icon}/></div><b>{value}</b><small>{detail}</small></div>
}
function Billing({rows}:{rows:Business[]}){
  const known=rows.filter(b=>expected(b)!==null);
  const balance=(b:Business)=>expected(b)!-received(b);
  return <div className="nw-stats">
    <Stat label="Expected fees" value={known.length?cash(sum(known,b=>expected(b)!)):'—'} icon="request_quote" detail={known.length+' with reports and terms'}/>
    <Stat label="Payments recorded" value={cash(sum(rows,received))} icon="payments" detail="Across selected businesses"/>
    <Stat label="Outstanding" value={known.length?cash(sum(known,b=>Math.max(0,balance(b)))):'—'} icon="account_balance_wallet" detail="Before external verification"/>
    <Stat label="Credits" value={known.length?cash(sum(known,b=>Math.max(0,-balance(b)))):'—'} icon="savings" detail="Above expected fees"/>
  </div>
}
function Overview({data,open}:{data:Portfolio;open:(b:Business,t:Tab)=>void}){
  const reports=data.rows.flatMap(b=>b.report?[b.report]:[]);
  const total=(fn:(r:Report)=>number,format=num)=>reports.length?format(sum(reports,fn)):'—';
  const [mode,set]=useState<'paid'|'orders'>('paid');
  const issues=data.rows.filter(b=>alerts(b).length&&(b.state!=='Resolved'||status(b)==='Stale'));
  const days=new Date(Number(data.month.slice(0,4)),Number(data.month.slice(5)),0).getDate();
  const points=Array.from({length:days},(_,i)=>sum(reports,r=>r.days.find(d=>d.day===i+1)?.[mode]??0));
  const max=Math.max(1,...points);
  const [hover,focus]=useState<number>();
  const format=mode==='paid'?cash:num;
  return <>
    <div className="nw-stats">
      <Stat icon="storefront" label="Businesses" value={num(data.rows.length)} detail={data.rows.filter(b=>status(b)==='Connected').length+' connected now'}/>
      <Stat icon="payments" label="Paid sales" value={total(r=>r.paid,cash)} detail={reports.length+' businesses reporting'}/>
      <Stat icon="local_laundry_service" label="Orders" value={total(r=>r.orders)} detail={total(r=>r.cancelled)+' cancelled separately'}/>
      <Stat icon="group" label="Customers" value={total(r=>r.customers)} detail="Active registered accounts"/>
    </div>
    <div className="nw-panels">
      <div className="nw-card">
        <header><h2>Daily activity</h2><div className="nw-switch">{(['paid','orders'] as const).map(m=><button key={m} aria-pressed={mode===m} onClick={()=>{set(m);focus(undefined)}}>{m==='paid'?'Paid sales':'Orders'}</button>)}</div></header>
        <div className="nw-legend">{monthYear(data.month)} · {hover===undefined?'Peak day '+format(Math.max(...points)):'Day '+(hover+1)+' · '+format(points[hover])}</div>
        {points.some(Boolean)?<div className="nw-chart" onMouseLeave={()=>focus(undefined)}>{points.map((n,i)=><button key={i} aria-label={'Day '+(i+1)+' · '+format(n)}
          onMouseEnter={()=>focus(i)} onFocus={()=>focus(i)} onClick={()=>focus(i)} onBlur={()=>focus(undefined)}>
          <i style={{height:(n/max*100)+'%'}}/>{(i===0||(i+1)%5===0)&&<small>{i+1}</small>}</button>)}</div>:<p className="nw-zero">{reports.length?'No activity for this measure':'Waiting for reports'}</p>}
      </div>
      <div className="nw-card"><header><h2>Needs attention</h2><a href="#/issues">View all</a></header>
        {!issues.length?<p className="nw-zero">No open reviews</p>:issues.slice(0,3).map(b=><button className="nw-alert" key={b.id} onClick={()=>open(b,'Issues')}>
          <I name="warning_amber"/><span><b>{b.name}</b><small>{alerts(b).join(' · ')}</small></span><I name="chevron_right"/></button>)}
      </div>
    </div>
  </>
}
type Column=[string,(b:Business)=>number|string|null,((b:Business)=>ReactNode)?];
function Directory({page,rows,open}:{page:string;rows:Business[];open:(b:Business)=>void}){
  const [sort,order]=useState({index:0,dir:1});
  const columns:Column[]=[['Business',b=>b.name,b=><button className="nw-business" onClick={()=>open(b)}><span>{b.name.slice(0,2).toUpperCase()}</span><div><b>{b.name}</b><small>{b.city||b.contact}</small></div></button>]];
  const metric=(title:string,fn:(r:Report)=>number,format=num):Column=>[title,b=>b.report?fn(b.report):null,b=>b.report?format(fn(b.report)):'—'];
  if(page==='billing')columns.push(metric('Paid sales',r=>r.paid,cash),['Expected',expected,b=>expected(b)===null?'—':cash(expected(b)!)],
    ['Received',received,b=>cash(received(b))],['Balance',b=>expected(b)===null?null:expected(b)!-received(b),b=>{
      const e=expected(b);
      return e===null?(b.plan?'No report':'Set terms'):<b className={e>received(b)?'nw-warn':'nw-good'}>{e===received(b)?'Settled':e<received(b)?cash(received(b)-e)+' credit':cash(e-received(b))}</b>
    }]);
  else if(page==='issues')columns.push(metric('Errors',errors),metric('Late orders',r=>r.late),metric('Complaints',r=>r.complaints),
    metric('Shift gap',r=>r.shiftGap,cash),['Review',b=>b.reviewed?b.state:alerts(b).length?'Open':'Clear']);
  else{
    columns.push(['Connection',status,b=><span className={'nw-state '+status(b)}>{status(b)}</span>]);
    if(page==='connections')columns.push(['Database',b=>b.database||b.report?.engine||null],metric('DB size',r=>r.databaseBytes,size),metric('Uploads',r=>r.filesBytes,size),
      ['API version',b=>b.report?.version||null],['Last sync',b=>b.last,b=>b.last?new Date(b.last).toLocaleString('en-IN'):'—']);
    else columns.push(metric('Customers',r=>r.customers),metric('Orders',r=>r.orders),metric('Paid sales',r=>r.paid,cash),metric('Active hours',hours),metric('Errors',errors));
  }
  const value=columns[sort.index][1];
  const compare=(a:ReturnType<typeof value>,b:ReturnType<typeof value>)=>typeof a==='number'&&typeof b==='number'?a-b:String(a??'').localeCompare(String(b??''),'en',{numeric:true});
  const list=[...rows].sort((a,b)=>compare(value(a),value(b))*sort.dir);
  return <div className="nw-scroll"><table><thead><tr>{columns.map(([label],i)=><th key={label} aria-sort={sort.index===i?(sort.dir===1?'ascending':'descending'):'none'}>
    <button onClick={()=>order({index:i,dir:sort.index===i?-sort.dir:1})}>{label}<span aria-hidden="true">{sort.index!==i?'↕':sort.dir===1?'↑':'↓'}</span></button>
  </th>)}<th/></tr></thead><tbody>{list.map(b=><tr key={b.id} onClick={()=>open(b)}>
    {columns.map(([label,get,display])=><td key={label}>{display?display(b):get(b)??'—'}</td>)}<td><I name="chevron_right"/></td>
  </tr>)}</tbody></table></div>
}

mount({site:'admin',Login:props=><InternalLogin owner portal="admin" mark={<OpsMark/>} intro={<OfficeIntro owner/>} {...props}/>,Dashboard:Owner});

import {BrandMark} from '../../packages/web/ui';
import {createContext,useContext,useEffect,useRef,useState,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {officeLink,ScopePicker,type Place} from '../../packages/web/workspaces';
import {LanguagePicker} from '../../packages/web/language-picker';
import {ThemePicker} from '../../packages/web/theme-picker';
import {useEmployee} from '../../packages/web/employee';
import {translate as t} from '../../packages/web/i18n';
import {Spin} from '../../packages/web/spin';
import {ErrorNote} from '../../packages/web/ui';
import {api,type User} from '../../packages/web/api';
import {useLoad} from '../../packages/web/lib';
import type {Overview} from './portal';

export function SymbolIcon({name}:{name:string}){
  return <i aria-hidden="true" className="ops-symbol">{name}</i>;
}
export function OpsMark(){return <span className="ops-mark"><BrandMark/></span>}
export function OfficeIntro({owner=false}:{owner?:boolean}={}){
  const [paused,setPaused]=useState(false);
  return <section className="ops-intro">
    <div className="ops-mascot" data-paused={paused}>
      <Spin kind="admin"/>
      <button type="button" onClick={()=>setPaused(!paused)} aria-label={t(paused?'Play animation':'Pause animation')}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <path d={paused?'M4 2L14 8L4 14Z':'M3 2H7V14H3ZM9 2H13V14H9Z'}/>
        </svg>
      </button>
    </div>
    {owner?<><h2>One view across your businesses.</h2><p>Monitor laundry operations, review service issues and reconcile monthly platform fees.</p></>:<>
    <h2>Every campus laundry office in view.</h2>
    <p>Compare orders, rush-hour counter traffic, and 2-sided verification trails across campuses and retail stores.</p>
    <div className="ops-features"><b>2-Sided Codes</b><b>Student Directory</b><b>Audit Ledger</b></div></>}
  </section>;
}

const names:Record<string,string>={'':'Operations Home',register:'Orders & Audit Ledger',students:'Students Directory',exceptions:'Exceptions & Follow-ups',notices:'Notices & Student Broadcasts',stats:'Analytics & Counter Traffic',reports:'Reports & Shift Register',campuses:'Workspaces',staff:'Team & Access',services:'Prices & Services',payments:'Payments & UPI Rules',settings:'Workspace Settings',data:'Data Exports & Backups',activity:'Security Activity Log'};
const mobile:Record<string,string>={'':'Everjoy Ops',register:'Orders Ledger',stats:'Analytics',data:'Data Exports',activity:'Activity Log',payments:'Payments & UPI',settings:'Settings'};
const icons:Record<string,string>={'':'home',register:'receipt_long',students:'group',exceptions:'warning',stats:'policy',reports:'table_view',campuses:'storefront'};
const groups=[['','register','students','exceptions','notices','stats','reports'],['campuses','staff','services','payments','settings','data','activity']];
type Link={key:string;label:string};
type Props={
  children:ReactNode;nav:Link[];current:Link;places:Place[];place:Place;pick:(place:Place)=>void;
  user:User;onSignOut:()=>void;onCounter?:()=>void;onPassword:()=>void;permit:()=>boolean;
  editorTitle:string;tabs:string[];version:number;
};
const HeaderContext=createContext<{actions:HTMLElement|null;info:HTMLElement|null;data?:Overview;place:Place;reload:()=>Promise<void>} | null>(null);
export const useOffice=()=>useContext(HeaderContext)!;
export function HeaderContent({children,info=false}:{children:ReactNode;info?:boolean}){
  const h=useOffice();
  const target=info?h.info:h.actions;
  return target?createPortal(children,target):null;
}
function QuickSearch({nav,places,place,pick,permit}:{nav:Link[];places:Place[];place:Place;pick:Props['pick'];permit:Props['permit']}){
  const [q,set]=useState('');
  const [show,display]=useState(false);
  const term=q.trim(),lower=term.toLowerCase();
  const links=nav.filter(n=>['register','students'].includes(n.key) || n.label.toLowerCase().includes(lower));
  const target=(n:Link)=>officeLink(place,n.key+(['register','students'].includes(n.key)?'?q='+encodeURIComponent(term)+(n.key==='register'?'&from=':''):''));
  return <form className="ops-search" role="search" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))display(false)}}
    onKeyDown={e=>{if(e.key==='Escape')display(false)}} onSubmit={e=>{e.preventDefault();if(term && links.length && permit()){window.location.hash=target(links[0]);display(false)}}}>
    <input type="search" aria-label="Search orders, students, or offices" placeholder="Search orders, students, or offices..." value={q} maxLength={120} onChange={e=>{set(e.target.value);display(true)}} onFocus={()=>display(true)}/>
    <button aria-label="Search"><SymbolIcon name="search"/></button>
    {show && term && <div className="ops-matches">
      {links.map(n=><a key={n.key} href={target(n)} onClick={e=>{if(!permit())e.preventDefault();display(false)}}>{t(n.label)} · {term}</a>)}
      {places.filter(w=>(w.name+' '+w.code).toLowerCase().includes(lower)).slice(0,8).map(w=><button key={w.id} type="button" onClick={()=>{pick(w);display(false)}}>{w.name} · {w.code}</button>)}
    </div>}
  </form>;
}

export function OpsShell(props:Props){
  const {children,nav,current,places,place,pick,user,onSignOut,onPassword,permit,editorTitle,tabs,version}=props;
  const page=current.key;
  const {can}=useEmployee();
  const [drawer,setDrawer]=useState(false);
  const [collapsed,collapse]=useState(false);
  const [group,expand]=useState(groups.findIndex(g=>g.includes(page)));
  const [actions,setActions]=useState<HTMLDivElement|null>(null);
  const [info,setInfo]=useState<HTMLDivElement|null>(null);
  const account=useRef<HTMLDetailsElement>(null);
  const overview=useLoad(()=>places.length && can('view')?api<Overview>('/admin/overview'):Promise.resolve(undefined),[version,places.length],{every:60000});
  const data=overview.data;
  useEffect(()=>{setDrawer(false);expand(groups.findIndex(g=>g.includes(page)));account.current?.removeAttribute('open')},[page,editorTitle]);
  useEffect(()=>{
    const close=(e:KeyboardEvent)=>{if(e.key==='Escape'){setDrawer(false);account.current?.removeAttribute('open')}};
    const away=(e:PointerEvent)=>{if(!account.current?.contains(e.target as Node))account.current?.removeAttribute('open')};
    document.addEventListener('keydown',close);document.addEventListener('pointerdown',away);
    return ()=>{document.removeEventListener('keydown',close);document.removeEventListener('pointerdown',away)};
  },[]);
  const retail=place.kind==='RETAIL';
  const title=editorTitle || (retail && page==='students'?'Customers Directory':retail && page==='notices'?'Notices & Broadcasts':names[page]||current.label);
  const twoSided=data?.ops?.twoSided;
  const count=data?.exceptions;
  const counts:Record<string,number|undefined>={register:data?.month.orders,students:data?.totals.students,exceptions:count};
  const has=(key:string)=>nav.some(n=>n.key===key);
  const label=(n:Link)=>n.key===''?'Overview':n.key==='students'&&retail?'Customers':t(n.label);
  const link=(n:Link,tab=false)=><a href={officeLink(place,n.key)} key={n.key} aria-current={page===n.key?'page':undefined}
    onClick={e=>{if(!permit())e.preventDefault();else setDrawer(false)}}>
    {tab && <SymbolIcon name={icons[n.key]}/>}{label(n)}
    {!tab && !!counts[n.key] && <small className={'count-'+n.key}>{counts[n.key]!.toLocaleString()}</small>}</a>;
  const search=<QuickSearch {...{nav,place,places,pick,permit}}/>;
  const picker=<ScopePicker places={places} selected={place} change={pick}/>;
  const code=place.name.split(/\s+/).map(x=>x[0]).join('').slice(0,3).toUpperCase();
  const verification=twoSided?'2-Sided Codes':twoSided===false?'Code settings':'';
  return <div className={'ops-shell'+(drawer?' ops-open':'')+(collapsed?' ops-narrow':'')} data-page={page}>
    <header className="ops-top">
      <button className="phone-only" aria-label="Open modules" onClick={()=>setDrawer(true)}><SymbolIcon name="menu"/></button>
      <a className="ops-brand" href={officeLink(place)} onClick={e=>{if(!permit())e.preventDefault()}}><OpsMark/><b className="wide-only">Everjoy Ops</b>
        <span className="phone-only"><b>{mobile[page]||label(current)}</b><small>{place.code}</small></span></a>
      <div className="ops-place wide-only">{picker}</div>
      {search}
      <div className="ops-user">
        {verification && <span className={'ops-tag'+(twoSided?' success':'')}><SymbolIcon name="verified_user"/>{twoSided?'2-Sided':verification}{twoSided && <span className="wide-only"> Codes</span>}</span>}
        {has('exceptions') && <a className="ops-bell" aria-label="Review exceptions" href={officeLink(place,'exceptions')} onClick={e=>{if(!permit())e.preventDefault()}}><SymbolIcon name="notifications"/>{!!count && <b>{count}</b>}</a>}
        {has('settings') && <a className="wide-only" aria-label="Workspace settings" href={officeLink(place,'settings')} onClick={e=>{if(!permit())e.preventDefault()}}><SymbolIcon name="tune"/></a>}
        <details className="ad-account" ref={account}>
          <summary aria-label={t('Account menu')}><b>{user.name.trim().split(/\s+/).slice(0,2).map(x=>x[0]).join('').toUpperCase()}</b><span>{user.name}</span></summary>
          <div><LanguagePicker/><ThemePicker/>
            {props.onCounter && place.id>0 && can('counter') && <button onClick={()=>{if(permit())props.onCounter?.()}}>Open the counter</button>}
            {nav.filter(n=>!groups.flat().includes(n.key)).map(n=>link(n))}
            <button onClick={()=>{account.current?.removeAttribute('open');onPassword()}}>{t('Change password')}</button><a href="guide/staff.html">Guide</a><button onClick={onSignOut}>Sign Out</button></div>
        </details>
      </div>
    </header>
    {drawer && <button className="ops-shade" aria-label="Close modules" onClick={()=>setDrawer(false)}/>}
    <aside className="ops-rail" aria-label="Modules">
      <button className="ops-modules" aria-label="Toggle modules" onClick={()=>drawer?setDrawer(false):collapse(!collapsed)}><span>Modules</span><SymbolIcon name={drawer?'close':'dock_to_left'}/></button>
      <div className="phone-only">{picker}{search}</div>
      <nav aria-label="Admin modules">{groups.map((keys,i)=>{
        const links=keys.flatMap(k=>nav.filter(n=>n.key===k));
        return !!links.length && <div key={i}><button aria-expanded={i===group} onClick={()=>{collapse(false);expand(i===group&&!collapsed?-1:i)}}>
          <SymbolIcon name={i?'admin_panel_settings':'local_laundry_service'}/><span>{i?'Administration':'Operations'}</span><SymbolIcon name={group===i?'expand_more':'chevron_right'}/></button>
          {i===group && links.map(n=>link(n))}</div>
      })}</nav>
      <div className="phone-only ops-other">{nav.filter(n=>!groups.flat().includes(n.key)).map(n=>link(n))}</div>
      <button className="ops-exit" aria-label="Sign out" onClick={onSignOut}><SymbolIcon name="logout"/><span>{t('Sign out')}</span></button>
    </aside>
    <div className="ops-body">
      <section className="ops-heading">
        {editorTitle && <a href={officeLink(place,page)}>‹ {current.label}</a>}
        <div className="ops-title"><div className="ops-label"><span className="ops-chip">{groups[1].includes(page)&&page!=='settings'?'ADMIN':code}</span>
          {!page && <span className="ops-chip quiet">Office Ops</span>}</div>
          <h1>{t(title)}{(!page||page==='settings') && <span className={page?'wide-only':''}> — {place.name}</span>}</h1>
          <div className="ops-actions" ref={setActions}/>
        </div>
        <div className="ops-meta" ref={setInfo}/>
      </section>
      <HeaderContext.Provider value={{actions,info,data,place,reload:overview.reload}}>{page==='' && overview.error && !data?<ErrorNote error={overview.error} retry={overview.reload}/>:children}</HeaderContext.Provider>
    </div>
    <nav className="ops-bottom" aria-label="Main pages">{tabs.flatMap(k=>nav.filter(n=>n.key===k)).map(n=>link(n,true))}
      <button className={!tabs.includes(page)?'selected':''} onClick={()=>setDrawer(true)}><SymbolIcon name="apps"/>Modules</button>
    </nav>
  </div>;
}

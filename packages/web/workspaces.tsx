import type {CounterAvailability} from '../shared/store-hours';
import { businessLabel, useEmployee } from './employee';
import { translate } from './i18n';
import { lazy, Suspense, useCallback, useMemo, useState, type FormEvent } from 'react';
import { api } from './api';
import { useFormAction, useLoad, useRoute } from './lib';
import { Button, ErrorNote, Field, Loading } from './ui';
import type { Pin } from './delivery-map';
import './styles/delivery.css';
import './styles/workspace-editor.css';

const DeliveryMap = lazy(() => import('./delivery-map'));

export type Place = {
  id: number; code: string; name: string; kind: 'CAMPUS' | 'RETAIL'; status: 'ACTIVE' | 'PAUSED'; timezone: string;
  lat?:number|null; lng?:number|null; address?:string; contact_name?: string; contact_phone?: string; contract_from?: string; contract_until?: string; monthly_value?: number; monthly_operating_cost?: number | null; notes?: string;
  counter_availability?:CounterAvailability;
  client_id?:number|null; university?:string|null; students?: number; unclaimed?: number; staff_count?: number; today_orders?: number;
};
export const officeScopes: Place[] = [
  { id:-1, code:'ALL', name:'All business', kind:'CAMPUS', status:'ACTIVE', timezone:'Asia/Kolkata' },
  { id:-2, code:'CAMPUSES', name:'Campus B2B2C · All campuses', kind:'CAMPUS', status:'ACTIVE', timezone:'Asia/Kolkata' },
];
export const officeLink = (place: Place, page='') => '#/w/' + place.code + '/' + page;

export function ScopePicker({ places, selected, change, specific=false }: {places:Place[]; selected:Place; change:(w:Place)=>void; specific?:boolean}) {
  const [filter,setFilter] = useState('');
  const { all } = useEmployee();
  const matches = places.filter(w=>w.id===selected.id || [w.name,w.code,w.address||''].some(x=>x.toLowerCase().includes(filter.trim().toLowerCase())));
  return <div className="scope-picker">
    {places.length>6 && <input aria-label={translate("Find workspace")} type="search" value={filter} onChange={e=>setFilter(e.target.value)} placeholder={translate("Find workspace")} />}
    <select aria-label={translate("Office workspace")} value={selected.id} onChange={e=>{
      const next=[...officeScopes,...places].find(w=>String(w.id)===e.target.value);
      if(next) change(next);
    }}>
      {specific && <option value={selected.id} disabled>{translate("Choose a workspace")}</option>}
      {all && !specific && <optgroup label={translate("Business")}>{officeScopes.map(w=><option key={w.id} value={w.id}>{translate(w.name)}</option>)}</optgroup>}
      {(['CAMPUS','RETAIL'] as const).map(kind=><optgroup key={kind} label={businessLabel(kind)}>
        {matches.filter(w=>w.kind===kind).map(w=><option key={w.id} value={w.id}>{w.name} · {w.code}</option>)}
      </optgroup>)}
    </select>
  </div>;
}

type Client={id:number;name:string};

export function Campuses({ onChanged,actions }: {actions?:(children:React.ReactNode)=>React.ReactNode;onChanged:()=>Promise<void>}) {
  const list=useLoad(()=>api<{rows:Place[];clients:Client[]}>('/admin/workspaces'),[],{every:60_000});
  const [,scope,,action,target,child]=useRoute();
  const [name,setName]=useState('');
  const {busy,error,submit}=useFormAction();
  const base='#/w/'+scope+'/campuses';
  const navigate=(suffix:string)=>{window.location.hash=base+suffix;};
  if(!list.data && !list.error) return <Loading/>;
  if(!list.data || !list.data.clients) return <ErrorNote error={list.error||'Client directory unavailable'} retry={list.reload}/>;
  const {rows:places,clients}=list.data;
  const place=action==='edit'?places.find(w=>w.id===Number(target)):undefined;
  const client=clients.find(c=>c.id===(action==='client'?Number(target):place?.client_id));
  const retailView=action==='retail'||(action==='new' && target==='retail')||place?.kind==='RETAIL';
  const back=<a href={base+(retailView?'/retail':'')}>← {retailView?'Retail Outlets':'Campus Clients'}</a>;
  if(action==='add-client') return <div className="stack">{back}
    <form className="ad-card stack" onSubmit={async e=>{
      e.preventDefault();
      const created=await submit(()=>api<{id:number}>('/admin/workspaces/clients',{method:'POST',body:{name}}),'Client created');
      if(created){setName('');await list.reload();window.location.replace(base+'/client/'+created.id);}
    }}>
      <h2>Add B2B2C-Campus client</h2>
      <Field label="University name"><input required minLength={2} maxLength={100} value={name} onChange={e=>setName(e.target.value)}/></Field>
      {error && <ErrorNote error={error}/>}
      <Button type="submit" tone="primary" busy={busy}>Create client</Button>
    </form></div>;
  if(action==='client' && !client || action==='edit' && !place) return <div className="ad-card">Workspace unavailable · {back}</div>;
  const kind=place?.kind ?? (action==='new' && target==='retail'?'RETAIL':client && child==='new'?'CAMPUS':undefined);
  if(kind){
    const suffix=client?'/client/'+client.id:kind==='RETAIL'?'/retail':'';
    return <WorkspaceEditor key={action+target} kind={kind} place={place} clients={clients} client={client} places={places}
      close={()=>window.location.replace(base+suffix)}
      done={async (code,owner)=>{
        const next=place?.code===scope ? '#/w/'+(code||'ALL')+'/campuses' : base;
        await Promise.all([onChanged(),list.reload()]);
        window.location.replace(next+(owner?'/client/'+owner:suffix));
      }}/>;
  }
  const rows=places.filter(w=>client?w.kind==='CAMPUS' && w.client_id===client.id:retailView&&w.kind==='RETAIL');
  const addButton=retailView
    ? <Button tone="primary" icon="plus" onClick={()=>navigate('/new/retail')}>{translate("Add retail outlet")}</Button>
    : <Button tone="primary" icon="plus" onClick={()=>navigate('/add-client')}>Add client</Button>;
  return <div className="stack">
    {!places.length && !client && <section className="ad-card stack">
      <h2>Set up your first workspace</h2>
      <p>Choose Campus Clients for a university or Retail Outlets for a store. Add services, prices, hours and staff before opening registration.</p>
    </section>}
    <nav className="ops-options workspace-sections" aria-label="Workspace sections">
      <a href={base} aria-current={!retailView?'page':undefined}>Campus Clients <small>B2B2C</small></a>
      <a href={base+'/retail'} aria-current={retailView?'page':undefined}>Retail Outlets <small>B2C</small></a>
    </nav>
    {client?<>{back}
      <div className="row-between"><h2>{client.name}</h2><Button icon="plus" tone="primary" onClick={()=>navigate('/client/'+client.id+'/new')}>Add campus workspace</Button></div>
      {!rows.length && <p className="ad-card">No campus workspaces yet. Add the first campus for this university.</p>}
    </>:<>
      {actions?.(addButton)}
      {retailView?<div className="row-between"><h2>Retail Outlets</h2>{actions?<small>{rows.length} {rows.length===1?'outlet':'outlets'}</small>:addButton}</div>:
        <section className="ad-card stack">
          <div className="row-between"><h2>Campus Clients</h2>{actions?<small>{clients.length} {clients.length===1?'client':'clients'}</small>:addButton}</div>
          {!clients.length && <p>Add a university to create its first campus workspace.</p>}
          {clients.map(c=>{
            const campuses=places.filter(w=>w.client_id===c.id && w.kind==='CAMPUS');
            return <a className="client-link" key={c.id} href={base+'/client/'+c.id}>
              <span><strong>{c.name}</strong><small>{campuses.length} {campuses.length===1?'campus':'campuses'} · {campuses.reduce((n,w)=>n+Number(w.students||0),0)} students</small></span>
              <span aria-hidden="true">›</span>
            </a>;
          })}
        </section>}
      {retailView&&!rows.length&&<p className="ad-card">No retail outlets yet.</p>}
    </>}
    {rows.map(w=><section className="ad-card" key={w.id}>
      <div className="row-between"><h2><a href={officeLink(w)}>{w.name}</a></h2><Button size="sm" onClick={()=>navigate('/edit/'+w.id)}>{translate("Edit")}</Button></div>
      <div className="workspace-facts">
        {w.counter_availability && <span className={'ops-tag '+(w.counter_availability.open&&w.counter_availability.scheduled?'success':'')}>
          {w.counter_availability.paused?'Closed · workspace paused':!w.counter_availability.scheduled&&!w.counter_availability.override
            ?'Hours not configured':w.counter_availability.open?'Open now':'Closed now'}
        </span>}
        <a href={officeLink(w,'settings?section=timings')}>{w.kind==='RETAIL'?'Outlet hours':'Campus hours'}</a>
      </div>
      <p>{w.address || "Address needed"}</p>
      <p>{businessLabel(w.kind)} · {w.code} · {w.status==='ACTIVE'?translate("Active"):translate("Paused")} · {w.timezone}</p>
      <div className="workspace-facts">
        {w.kind==='CAMPUS' && <><span>{w.students}{" "}{translate("students")}</span><span>{Number(w.students)-Number(w.unclaimed)}{" "}{translate("claimed")}</span><span>{w.unclaimed}{" "}{translate("unclaimed")}</span></>}
        <span>{w.today_orders}{" "}{translate("orders today")}</span><span>{w.staff_count}{" "}{translate("staff assigned")}</span>
      </div>
    </section>)}
  </div>;
}

function WorkspaceEditor({kind,place,places,clients,client,close,done}:{clients:Client[];client?:Client;kind:Place['kind'];place?:Place;places:Place[];close:()=>void;done:(code?:string,owner?:number)=>Promise<void>}) {
  const {all}=useEmployee();
  const retail=kind==='RETAIL';
  const sources=places.filter(w=>w.kind===kind);
  const [coords,setCoords]=useState({lat:place?.lat?.toString()??'',lng:place?.lng?.toString()??''});
  const [mapVersion,recenter]=useState(0);
  const changePin=useCallback((point:Pin|null)=>{
    setCoords({lat:point?.lat.toFixed(6)??'',lng:point?.lng.toFixed(6)??''});
  },[]);
  const pin=useMemo(()=>coords.lat && coords.lng && Math.abs(Number(coords.lat))<=90 && Math.abs(Number(coords.lng))<=180
    ? {lat:Number(coords.lat),lng:Number(coords.lng)} : null,[coords]);
  const [draft,setDraft]=useState({client_id:client?.id,address:place?.address||'',name:place?.name||'',code:place?.code||'',timezone:place?.timezone||'Asia/Kolkata',status:place?.status||(places.length?'ACTIVE':'PAUSED'),
    contact_name:place?.contact_name||'',contact_phone:place?.contact_phone||'',contract_from:place?.contract_from||'',contract_until:place?.contract_until||'',
    monthly_operating_cost:place?.monthly_operating_cost?.toString()||'',monthly_value:place?.monthly_value?.toString()||'',notes:place?.notes||'',copy_from:sources[0]?.id,hostels:''});
  const {busy,error,submit}=useFormAction();
  const title=place?'Edit '+place.name:translate(retail?'Add retail outlet':'Add campus');
  const money=(key:'monthly_value'|'monthly_operating_cost',label:string)=><Field label={label}>
    <input type="number" min="0" max="1000000000000" step="0.01" value={draft[key]} onChange={e=>setDraft({...draft,[key]:e.target.value})}/>
  </Field>;
  async function save(e:FormEvent) {
    e.preventDefault();
    if(busy) return;
    const body={...draft,kind,lat:pin?.lat??null,lng:pin?.lng??null,
      monthly_operating_cost:draft.monthly_operating_cost===''?null:Number(draft.monthly_operating_cost),
      monthly_value:draft.monthly_value===''?null:Number(draft.monthly_value),
      hostels:Array.from(new Set(draft.hostels.split('\n').map(x=>x.trim()).filter(Boolean)))};
    const result=await submit(()=>api<{id?:number}>(place?'/admin/workspaces/'+place.id:'/admin/workspaces',{method:place?'PATCH':'POST',body}),place?translate("Workspace saved"):translate(retail?"Retail outlet created":"Campus created"));
    if(result) await done(draft.code.trim().toUpperCase(),draft.client_id);
  }
  return <div className="workspace-editor">
    <div className="row-between">
      <h2>{title}</h2>
      <Button icon="back" size="sm" onClick={close}>Back to workspaces</Button>
    </div>
    <form onSubmit={save}>
      <div className="workspace-columns">
        <div className="workspace-sections">
          <section className="ad-card">
            <h3>Workspace details</h3>
            {!retail && <Field label="Parent university">
              <select required disabled={!place} value={draft.client_id??''} onChange={e=>setDraft({...draft,client_id:Number(e.target.value)})}>
                <option value="" disabled>Choose a university</option>
                {clients.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </Field>}
            <Field label="Display name"><input required minLength={2} maxLength={80} value={draft.name} onChange={e=>setDraft({...draft,name:e.target.value})}/></Field>
            <div className="workspace-pair">
              <Field label={retail?'Outlet ID':'Institution ID'} hint="2–12 letters or digits, starting with a letter">
                <input required maxLength={12} pattern="[A-Z][A-Z0-9]{1,11}" value={draft.code} onChange={e=>setDraft({...draft,code:e.target.value.toUpperCase()})}/>
              </Field>
              <Field label={translate("Status")} hint={!places.length ? 'Keep registration paused until your services and prices are ready.' : undefined}><select value={draft.status} onChange={e=>setDraft({...draft,status:e.target.value as Place['status']})}><option value="ACTIVE">{translate("Active")}</option><option value="PAUSED">{translate("Paused")}</option></select></Field>
            </div>
            <Field label="Timezone"><input required maxLength={80} value={draft.timezone} onChange={e=>setDraft({...draft,timezone:e.target.value})}/></Field>
          </section>
          <section className="ad-card">
            <h3>Contact information</h3>
            <div className="workspace-pair">
              <Field label="Contact person"><input maxLength={100} value={draft.contact_name} onChange={e=>setDraft({...draft,contact_name:e.target.value})}/></Field>
              <Field label="Contact phone"><input type="tel" maxLength={25} value={draft.contact_phone} onChange={e=>setDraft({...draft,contact_phone:e.target.value})}/></Field>
            </div>
            <Field label={translate("Notes")}><textarea maxLength={2000} value={draft.notes} onChange={e=>setDraft({...draft,notes:e.target.value})}/></Field>
          </section>
          {!retail && <section className="ad-card">
            <h3>Campus contract</h3>
            <div className="workspace-pair">
              <Field label="Contract starts"><input type="date" value={draft.contract_from} onChange={e=>setDraft({...draft,contract_from:e.target.value})}/></Field>
              <Field label="Contract ends"><input type="date" min={draft.contract_from} value={draft.contract_until} onChange={e=>setDraft({...draft,contract_until:e.target.value})}/></Field>
              {money('monthly_value','Monthly contract value (₹)')}
              {money('monthly_operating_cost','Monthly operating cost (₹)')}
            </div>
          </section>}
        </div>
        <div className="workspace-sections">
          <section className="ad-card">
            <h3>Location</h3>
            <Field label="Full address" hint="Include the building or shop number, street, city and PIN code.">
              <textarea required minLength={5} maxLength={300} value={draft.address} onChange={e=>setDraft({...draft,address:e.target.value})}/>
            </Field>
            <Suspense fallback={<Loading/>}>
              <DeliveryMap label="Workspace location" key={mapVersion} pin={pin} change={changePin}/>
            </Suspense>
            <div className="workspace-pair">
              {(['lat','lng'] as const).map(axis=>{
                const bound=axis==='lat'?90:180;
                return <Field key={axis} label={axis==='lat'?'Latitude':'Longitude'}>
                  <input type="number" min={-bound} max={bound} step="any" required={!!(coords.lat||coords.lng)} value={coords[axis]}
                    onChange={e=>setCoords({...coords,[axis]:e.target.value})} onBlur={()=>{if(pin) recenter(v=>v+1);}}/>
                </Field>;
              })}
            </div>
          </section>
          {!place && <section className="ad-card">
            <h3>Initial setup</h3>
            {sources.length ? <Field label={translate("Copy rules and prices from")} hint="Review payment details and store rules before taking orders.">
              <select required value={draft.copy_from} onChange={e=>setDraft({...draft,copy_from:Number(e.target.value)})}>
                {sources.map(w=><option key={w.id} value={w.id}>{w.name} · {w.code}</option>)}
              </select>
            </Field> : <p>Set up services, prices, rules and payments before taking orders.</p>}
            {!retail && <Field label={translate("Hostels, one per line")}><textarea value={draft.hostels} onChange={e=>setDraft({...draft,hostels:e.target.value})}/></Field>}
          </section>}
        </div>
      </div>
      {error && <ErrorNote error={error}/>}
      <div className="workspace-actions">
        <Button type="button" disabled={busy} onClick={close}>{translate("Cancel")}</Button>
        <Button type="submit" tone="primary" busy={busy}>{translate(place?'Save changes':retail?'Create retail outlet':'Create campus')}</Button>
      </div>
    </form>
    {place && all && <WorkspaceDeletion place={place} done={done}/>}
  </div>;
}

function WorkspaceDeletion({place,done}:{place:Place;done:()=>Promise<void>}) {
  const [confirming,setConfirming]=useState(false);
  const {busy,error,submit}=useFormAction();
  async function remove(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(busy) return;
    const fields=new FormData(e.currentTarget);
    const body={code:fields.get('code'),password:fields.get('password')};
    if(await submit(()=>api('/admin/workspaces/'+place.id,{method:'DELETE',body}), 'Workspace deleted')) await done();
  }
  return <section className="ad-card workspace-delete">
    <div className="row-between">
      <div><h3>Delete workspace</h3><p>Disable access to {place.name} and remove it from workspace lists. Historical records are retained. Complete open orders and pickups first.</p></div>
      {!confirming && <Button icon="trash" tone="danger" onClick={()=>setConfirming(true)}>Delete workspace</Button>}
    </div>
    {confirming && <form onSubmit={remove}>
      <div className="workspace-pair">
        <Field label={'Type '+place.code+' to confirm'}>
          <input name="code" required autoComplete="off" pattern={place.code} autoFocus/>
        </Field>
        <Field label="Your admin password"><input name="password" type="password" autoComplete="current-password" required/></Field>
      </div>
      {error && <ErrorNote error={error}/>}
      <div className="workspace-actions">
        <Button type="button" disabled={busy} onClick={()=>setConfirming(false)}>Cancel</Button>
        <Button type="submit" tone="danger" busy={busy}>Confirm deletion</Button>
      </div>
    </form>}
  </section>;
}

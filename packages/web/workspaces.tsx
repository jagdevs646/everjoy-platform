import { businessLabel, useEmployee } from './employee';
import { translate } from './i18n';
import { useState, type FormEvent } from 'react';
import { api } from './api';
import { useFormAction, useLoad } from './lib';
import { Button, ErrorNote, Field, Loading, Sheet } from './ui';

export type Place = {
  id: number; code: string; name: string; kind: 'CAMPUS' | 'RETAIL'; status: 'ACTIVE' | 'PAUSED'; timezone: string;
  address?:string; contact_name?: string; contact_phone?: string; contract_from?: string; contract_until?: string; monthly_value?: number; monthly_operating_cost?: number | null; notes?: string;
  students?: number; unclaimed?: number; staff_count?: number; today_orders?: number;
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

export function Campuses({ onChanged }: {onChanged:()=>void}) {
  const list=useLoad(()=>api<{rows:Place[]}>('/admin/workspaces'),[]);
  const [edit,setEdit]=useState<Place | Place['kind'] | null>(null);
  if(!list.data) return list.error ? <ErrorNote error={list.error} retry={list.reload}/> : <Loading/>;
  return <div className="stack">
    <div className="btn-pair"><Button tone="primary" icon="plus" onClick={()=>setEdit('CAMPUS')}>{translate("Add campus")}</Button>
      <Button icon="plus" onClick={()=>setEdit('RETAIL')}>{translate("Add retail outlet")}</Button></div>
    {list.data.rows.map(w=><section className="ad-card" key={w.id}>
      <div className="row-between"><h2><a href={officeLink(w)}>{w.name}</a></h2><Button size="sm" onClick={()=>setEdit(w)}>{translate("Edit")}</Button></div>
      <p>{w.address || "Address needed"}</p>
      <p>{businessLabel(w.kind)} · {w.code} · {w.status==='ACTIVE'?translate("Active"):translate("Paused")} · {w.timezone}</p>
      <div className="workspace-facts">
        {w.kind==='CAMPUS' && <><span>{w.students}{" "}{translate("students")}</span><span>{Number(w.students)-Number(w.unclaimed)}{" "}{translate("claimed")}</span><span>{w.unclaimed}{" "}{translate("unclaimed")}</span></>}
        <span>{w.today_orders}{" "}{translate("orders today")}</span><span>{w.staff_count}{" "}{translate("staff assigned")}</span>
      </div>
    </section>)}
    {edit && <CampusForm kind={typeof edit==='string'?edit:edit.kind} place={typeof edit==='string'?undefined:edit} places={list.data.rows} close={()=>setEdit(null)} done={async w=>{
      setEdit(null); await list.reload(); onChanged(); if(w) window.location.hash=officeLink(w);
    }}/>}
  </div>;
}

function CampusForm({kind,place,places,close,done}:{kind:Place['kind']; place?:Place; places:Place[]; close:()=>void; done:(w?:Place)=>void}) {
  const retail=kind==='RETAIL';
  const sources=places.filter(w=>w.kind===kind);
  const [step,setStep]=useState(0);
  const [draft,setDraft]=useState({address:place?.address||'',name:place?.name||'',code:place?.code||'',timezone:place?.timezone||'Asia/Kolkata',status:place?.status||'ACTIVE',
    contact_name:place?.contact_name||'',contact_phone:place?.contact_phone||'',contract_from:place?.contract_from||'',contract_until:place?.contract_until||'',
    monthly_operating_cost:place?.monthly_operating_cost?.toString()||'',monthly_value:place?.monthly_value?.toString()||'',notes:place?.notes||'',copy_from:sources[0]?.id,hostels:''});
  const {busy,error,submit}=useFormAction();
  const input=(key:'address'|'name'|'code'|'timezone'|'contact_name'|'contact_phone'|'contract_from'|'contract_until'|'monthly_value'|'monthly_operating_cost',label:string,type='text',required=false)=>
    <Field label={label}><input type={type} value={draft[key]} required={required} onChange={e=>setDraft({...draft,[key]:e.target.value})}/></Field>;
  const last=place?1:2;
  async function save(e:FormEvent) {
    e.preventDefault(); if(step<last){setStep(step+1);return;}
    const body={...draft,kind,monthly_operating_cost:draft.monthly_operating_cost===''?null:Number(draft.monthly_operating_cost),monthly_value:draft.monthly_value===''?null:Number(draft.monthly_value),hostels:Array.from(new Set(draft.hostels.split('\n').map(x=>x.trim()).filter(Boolean)))};
    const result=await submit(()=>api<{id?:number}>(place?'/admin/workspaces/'+place.id:'/admin/workspaces',{method:place?'PATCH':'POST',body}),place?translate("Workspace saved"):translate(retail?"Retail outlet created":"Campus created"));
    if(result) done(place?undefined:{...draft,id:result.id!,kind,code:draft.code.trim().toUpperCase(),monthly_value:body.monthly_value??undefined,monthly_operating_cost:body.monthly_operating_cost});
  }
  return <Sheet title={place?'Edit '+place.name:translate(retail?"Add retail outlet":"Add campus")} onClose={close}><form className="stack" onSubmit={save}>
    <h2>{['Workspace details',retail?'Contact information':'Contact and contract',retail?'Copy store settings':'Copy settings and add hostels'][step]}</h2>
    {step===0 && <>{input('name','Display name','text',true)}{input('address','Full address','text',true)}{input('code',retail?'Outlet ID':'Institution ID','text',true)}{input('timezone','Timezone','text',true)}
      <Field label={translate("Status")}><select value={draft.status} onChange={e=>setDraft({...draft,status:e.target.value as Place['status']})}><option value="ACTIVE">{translate("Active")}</option><option value="PAUSED">{translate("Paused")}</option></select></Field></>}
    {step===1 && <>{input('contact_name','Contact person')}{input('contact_phone','Contact phone','tel')}
      {!retail && <>{input('contract_from','Contract starts','date')}{input('contract_until','Contract ends','date')}{input('monthly_value','Monthly contract value (₹)','number')}{input('monthly_operating_cost','Monthly operating cost (₹, optional)','number')}</>}
      <Field label={translate("Notes")}><textarea value={draft.notes} onChange={e=>setDraft({...draft,notes:e.target.value})}/></Field></>}
    {step===2 && <><Field label={translate("Copy rules and prices from")}><select value={draft.copy_from} onChange={e=>setDraft({...draft,copy_from:Number(e.target.value)})}>
      {sources.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}</select></Field>
      {!retail && <Field label={translate("Hostels, one per line")}><textarea value={draft.hostels} onChange={e=>setDraft({...draft,hostels:e.target.value})}/></Field>}</>}
    {error && <ErrorNote error={error}/>}
    <div className="field-row">{step>0 && <Button type="button" onClick={()=>setStep(step-1)}>{translate("Back")}</Button>}<Button type="submit" tone="primary" busy={busy}>{step<last?translate("Next"):place?translate("Save"):translate(retail?"Create retail outlet":"Create campus")}</Button></div>
  </form></Sheet>;
}

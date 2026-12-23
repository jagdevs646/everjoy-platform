import {hoursLabel,withinHours,type Hours} from '../shared/store-hours';
import { FormEvent, lazy, Suspense, useEffect, useState } from 'react';
import { api, ApiError, Order, Service } from './api';
import { translate as t, uiLocale } from './i18n';
import { go, useFormAction, useLoad } from './lib';
import { Button, ErrorNote, Field, Icon, Loading, Sheet, Switch } from './ui';
import type { Pin } from './delivery-map';
import './styles/delivery.css';

const DeliveryMap=lazy(()=>import('./delivery-map'));
type Address={id:number;label:string;house:string;locality:string;city:string;postcode:string;landmark:string;
  preferred:number;lat:number|null;lng:number|null};
export type Booking={
  id:number;user_id:number;name:string;mobile:string;address:string;lat:number|null;lng:number|null;
  pickup_day:string;pickup_time:string;instructions:string;service_id:number;service_name:string;
  state:'REQUESTED'|'ACCEPTED'|'LINKED'|'DISPATCHED';order_id:number|null;order_no:string|null;order_status:Order['status']|null;
};
type Data={hours?:Hours & {open:boolean;timezone?:string;opensAt?:string;next?:{date:string;time:string}};addresses:Address[];rows:Booking[];today:string;lastDay:string};
type Catalog=Pick<Service,'id'|'name'>[];
const path='/me/delivery';
const label=(a:Address)=>[a.house,a.locality,a.city,a.postcode,a.landmark].filter(Boolean).join(', ');
export const tripTime=(b:Booking)=>new Date(b.pickup_day+'T'+b.pickup_time).toLocaleString(uiLocale(),{day:'numeric',month:'short',hour:'numeric',minute:'2-digit'});
export const tripStatus=(b:Booking)=>b.state==='REQUESTED'?t('Awaiting confirmation'):b.state==='ACCEPTED'?t('Pickup confirmed'):
  b.state==='DISPATCHED'?t('Out for delivery'):b.order_status==='READY'?t('Ready for delivery'):b.order_status==='WASHING'?t('Washing'):t('Laundry received');

function bookingStatus(hours:NonNullable<Data['hours']>){
  if(hours.open) return 'Counter open';
  if(!hours.opensAt) return 'Bookings are closed';
  return 'Bookings reopen '+new Date(hours.opensAt).toLocaleString(uiLocale(),{
    timeZone:hours.timezone,weekday:'short',day:'numeric',month:'short',hour:'numeric',minute:'2-digit',timeZoneName:'short'
  });
}

type BookingDraft={serviceId?:number;instructions:string};
export function HomeDelivery({services,profileAddress,estimate}:{services:Catalog;profileAddress?:string;estimate?:BookingDraft}) {
  const list=useLoad(async()=>{
    try { return await api<Data>(path); }
    catch(e) { if(e instanceof ApiError && e.status===403) return null; throw e; }
  },[],{every:30000});
  const [screen,setScreen]=useState<'book'|'addresses'|null>(null);
  const {busy,error,submit}=useFormAction();
  const d=list.data;
  const opensAt=d?.hours?.opensAt;
  useEffect(()=>{
    if(!opensAt) return;
    const wait=Date.parse(opensAt)-Date.now();
    if(wait<0) return;
    const timer=setTimeout(()=>void list.reload(),wait+500);
    return ()=>clearTimeout(timer);
  },[opensAt,list.reload]);
  if(!d) return list.error ? <ErrorNote error={list.error} retry={list.reload}/> : null;
  const pending=d.rows.some(b=>!b.order_id);
  async function cancel(b:Booking){
    if(!window.confirm(t('Cancel this pickup?'))) return;
    await submit(()=>api(path+'/bookings/'+b.id,{body:{action:'CANCEL'}}),t('Pickup cancelled'));
    await list.reload();
  }
  const sheet=screen && <BookingSheet data={d} services={services} profileAddress={profileAddress} booking={screen==='book'}
    estimate={estimate} reload={list.reload} close={()=>setScreen(null)}/>;
  const book=()=>{setScreen('book');void list.reload();};
  if(estimate) return pending ? <button onClick={()=>go('')}>{t('View pickup')}</button> :
    <><button className="estimate-book" onClick={book}>{t('Book')}</button>{sheet}</>;
  const address=d.addresses.find(a=>a.preferred) ?? d.addresses[0];
  return <section className="pickup-options">
    {d.rows.map(b=><div className="home-service home-trip" key={b.id}>
      <strong>{tripStatus(b)}</strong>
      <span>{b.service_name} · {b.order_no || tripTime(b)}</span>
      <small>{b.address}</small>
      {b.order_id ? <button className="delivery-link" onClick={()=>go('slip/'+b.order_id)}>{t('Open slip')}</button> :
        <button className="delivery-link" disabled={busy} onClick={()=>cancel(b)}>{t('Cancel pickup')}</button>}
    </div>)}
    {(error || list.error) && <ErrorNote error={error || list.error!} retry={list.reload}/>}
    {!pending && (services.length ? <button className="pickup-action" onClick={book}>
      <Icon name="truck" size={24}/><span><b>{d.hours?.open===false?t('Plan a pickup'):t('Book a pickup')}</b>
        {d.hours && <small>{d.hours.open?hoursLabel(d.hours):bookingStatus(d.hours)}</small>}</span>
      <Icon name="next" size={18}/></button> : <p className="muted">{t('No services available')}</p>)}
    <button className="pickup-address" onClick={()=>setScreen('addresses')}>
      <Icon name="home" size={21}/><span><b>{t('Home pickup and delivery')}</b>
        <small>{address ? label(address) : profileAddress || t('Saved addresses')}</small></span>
      <Icon name="next" size={17}/>
    </button>
    {sheet}
  </section>;
}

function BookingSheet({data,services,profileAddress,booking,reload,close,estimate}:{data:Data;services:Catalog;profileAddress?:string;
  booking:boolean;reload:()=>Promise<void>;close:()=>void;estimate?:BookingDraft}){
  const [edit,setEdit]=useState<Address|'new'|null>(booking && data.hours?.open!==false && !data.addresses.length?'new':null);
  const [chosen,setChosen]=useState(data.addresses[0]?.id);
  const [service,setService]=useState(estimate?.serviceId ?? services[0]?.id);
  const [day,setDay]=useState(data.hours?.next?.date??data.today);
  const [time,setTime]=useState('');
  const [instructions,setInstructions]=useState(estimate?.instructions ?? '');
  const {busy,error,submit}=useFormAction();
  const address=data.addresses.find(a=>a.id===chosen) || data.addresses[0];
  const outside=data.hours && (!data.hours.open || !!time && !withinHours(data.hours,day,time));
  async function remove(id:number){
    if(!window.confirm(t('Remove this saved address? Existing bookings keep their original address.'))) return;
    await submit(()=>api(path+'/addresses/'+id,{method:'DELETE'}));
    await reload();
  }
  async function book(e:FormEvent){
    e.preventDefault();
    if(!booking || !address || busy || outside) return;
    const result=await submit(()=>api(path+'/bookings',{body:{addressId:address.id,serviceId:service,day,time,instructions}}),t('Pickup requested'));
    await reload();
    if(result) close();
  }
  if(edit) return <AddressEditor current={edit==='new'?undefined:edit} initial={!data.addresses.length?profileAddress:undefined}
    close={()=>setEdit(null)} saved={async id=>{await reload();setChosen(id);setEdit(null);}}/>;
  return <Sheet title={booking?t('Book a pickup'):t('Saved addresses')} onClose={close}>
    <form className="stack" onSubmit={book}>
      {booking && data.hours?.open===false && <p role="status"><b>{bookingStatus(data.hours)}</b><br/>You can prepare your pickup here. Submit it when the counter opens.</p>}
      {booking && <p className="muted small">{t('We’ll collect and return your laundry at the same address.')}</p>}
      {data.addresses.map(a=><div className="delivery-address" key={a.id}>
        <label>{booking && <input type="radio" name="destination" checked={address.id===a.id} onChange={()=>setChosen(a.id)}/>}
          <span><b>{a.label}</b>{!!a.preferred && <small> · {t('Default')}</small>}<br/>{label(a)}</span>
        </label>
        <div className="delivery-actions">
          <Button size="sm" type="button" tone="plain" onClick={()=>setEdit(a)}>{t('Edit')}</Button>
          <Button size="sm" type="button" tone="plain" onClick={()=>remove(a.id)} disabled={busy}>{t('Remove')}</Button>
        </div>
      </div>)}
      <Button type="button" icon="plus" onClick={()=>setEdit('new')}>{t('Add address')}</Button>
      {booking && address && <>
        {estimate?.instructions && <p className="small">{t('Choose the main service and review the estimated items in your instructions.')}</p>}
        <Field label={t('Service')}><select required value={service} onChange={e=>setService(Number(e.target.value))}>
          {services.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}
        </select></Field>
        <div className="delivery-pair">
          <Field label={t('Pickup date')}><input type="date" required value={day} min={data.today} max={data.lastDay} onChange={e=>setDay(e.target.value)}/></Field>
          <Field label={t('Preferred time')}><input type="time" required value={time} onChange={e=>setTime(e.target.value)}/></Field>
        </div>
        <Field label={t('Instructions (optional)')}><textarea rows={3} value={instructions} maxLength={200} onChange={e=>setInstructions(e.target.value)}/></Field>
        <p className="small muted">{t('Staff will confirm your pickup. Final pricing depends on the laundry received.')}</p>
      </>}
      {instructions.length>200 && <p role="alert">Shorten the instructions to 200 characters before booking.</p>}
      {error && <ErrorNote error={error}/>}
       {booking && data.hours && <p role="status" className="small">{outside && data.hours.open?'Choose a time during opening hours':'Counter hours'} · {hoursLabel(data.hours)}</p>}
      {booking && address && <Button disabled={outside || instructions.length>200} tone="primary"  busy={busy} type="submit">{t('Request pickup')}</Button>}
    </form>
  </Sheet>;
}

function AddressEditor({current,initial,close,saved}:{current?:Address;initial?:string;close:()=>void;saved:(id:number)=>Promise<void>}){
  const [pin,setPin]=useState<Pin|null>(current?.lat!=null && current.lng!=null ? {lat:current.lat,lng:current.lng}:null);
  const {busy,error,submit}=useFormAction();
  const [label,setLabel]=useState(current?.label || t('Home'));
  const [preferred,setPreferred]=useState(!!current?.preferred);
  async function save(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    const fields=Object.fromEntries(new FormData(e.currentTarget));
    const result=await submit(()=>api<{id:number}>(path+'/addresses',{body:{...fields,...pin,preferred,id:current?.id,label}}));
    if(result) await saved(result.id);
  }
  return <Sheet title={current?t('Edit address'):t('Add address')} onClose={close}>
    <form className="stack" onSubmit={save}>
      <Suspense fallback={<Loading/>}><DeliveryMap pin={pin} change={setPin}/></Suspense>
      <Field label={t('House, flat or room')}><input required name="house" defaultValue={current?.house??initial?.slice(0,100)} maxLength={100}/></Field>
      <Field label={t('Street and area')}><input required name="locality" defaultValue={current?.locality} maxLength={100} minLength={2}/></Field>
      <div className="delivery-pair">
        <Field label={t('City')}><input required name="city" defaultValue={current?.city} maxLength={60} minLength={2}/></Field>
        <Field label={t('PIN code')}><input required name="postcode" defaultValue={current?.postcode} inputMode="numeric" maxLength={6} pattern="[1-9][0-9]{5}"/></Field>
      </div>
      <Field label={t('Landmark (optional)')}><input name="landmark" defaultValue={current?.landmark} maxLength={100}/></Field>
      <Field label={t('Save as')}><input required value={label} maxLength={30} onChange={e=>setLabel(e.target.value)}/></Field>
      <div className="delivery-actions">{['Home','Work','Other'].map(v=><Button type="button" key={v} size="sm" aria-pressed={label===t(v)}
        tone={label===t(v)?'primary':'quiet'} onClick={()=>setLabel(t(v))}>{t(v)}</Button>)}</div>
      {!current?.preferred && <Switch label={t('Use as default address')} checked={preferred} onChange={setPreferred}/>}
      {error && <ErrorNote error={error}/>}
      <Button tone="primary" busy={busy}>{t('Save address')}</Button>
    </form>
  </Sheet>;
}

import { useEmployee } from './employee';
import { lazy, Suspense, useState } from 'react';
import { api } from './api';
import { Booking, tripStatus, tripTime } from './delivery';
import { translate as t } from './i18n';
import { useFormAction, useLoad } from './lib';
import { Button, ErrorNote, Field, Loading, Switch } from './ui';

export function CustomerAccess({id}:{id:number}){
  const path='/admin/delivery-access/'+id;
  type Access={allowed:boolean;enabled:boolean};
  const d=useLoad(()=>api<Access>(path),[id]);
  const {busy,error,submit}=useFormAction();
  async function change(allowed:boolean){
    if(busy) return;
    const r=await submit(()=>api<Access>(path,{method:'PUT',body:{allowed}}),t('Access updated'));
    if(r) d.set(r);
  }
  return <>
    {d.data && <Switch checked={d.data.allowed} onChange={change} label={t('Home pickup and delivery')}
      hint={d.data.enabled?t('Allow this customer to book from home.'):t('Home service is off in workspace settings.')}/>}
    {(error || d.error) && <ErrorNote error={error || d.error!}/>}
  </>;
}

const TripMap=lazy(()=>import('./trip-map'));
type AssignedBooking = Booking & { assigned_to:number|null; assigned_name:string|null };
type Driver = { id:number; name:string };
export function DeliveryQueue({receive,openOrder}:{receive?:(b:Booking)=>Promise<void>;openOrder:(id:number)=>void}){

  const {driver,can} = useEmployee();
  const canAssign = !driver && can('approve','delivery');
  const drivers = useLoad(()=>canAssign ? api<{rows:Driver[]}>('/ops/delivery/drivers') :
    Promise.resolve({rows:[] as Driver[]}),[canAssign]);
  const [trip,setTrip]=useState<number>();
  const [filter,setFilter]=useState('ALL');
  const [offset,setOffset]=useState(0);
  const {busy,error,submit}=useFormAction();
  const list=useLoad(()=>api<{rows:AssignedBooking[];total:number}>('/ops/delivery?offset='+offset+'&filter='+filter),[offset,filter],{every:10000});
  const total=list.data?.total || 0;
  async function assign(id:number, user_id:number|null){
    await submit(()=>api('/ops/delivery/'+id+'/assign',{method:'PUT',body:{user_id}}),t('Assignment saved'));
    await list.reload();
  }
  async function act(b:Booking,action:'CANCEL'|'ACCEPT'|'DISPATCH'){
    if(action==='CANCEL' && !window.confirm(t('Cancel this pickup?'))) return;
    await submit(()=>api('/ops/delivery/'+b.id,{body:{action}}));
    await list.reload();
  }
  if(!list.data) return list.error?<ErrorNote error={list.error} retry={list.reload}/>:<Loading/>;
  return <div className="stack">
        <div className="row-between"><h2>Active trips · {total}</h2><Button size="sm" onClick={()=>void list.reload()}>Refresh</Button></div>
        <nav className="rush-chips" aria-label="Filter trips">
          {[['ALL','All trips'],['FREE','Unassigned'],['OUT','Out for delivery']].map(([key,label])=>driver && key==='FREE'?null:
            <button key={key} aria-pressed={filter===key} onClick={()=>{setFilter(key);setTrip(undefined);setOffset(0);}}>{label}</button>)}
        </nav>
        {(error || list.error) && <ErrorNote error={error || list.error!} retry={list.reload}/>}
        {drivers.error && <ErrorNote error={drivers.error} retry={drivers.reload}/>}
        {!total && <p>{filter!=='ALL'?'No matching trips.':driver?'No trips assigned to you.':t('No pending trips.')}</p>}
        {list.data?.rows.map(b=><section key={b.id} className="delivery-job">
          <div className="row-between"><strong>{tripStatus(b)}</strong><span>{b.order_no || tripTime(b)}</span></div>
          <p>{b.name} · <a href={'tel:'+b.mobile}>{b.mobile}</a></p>
          <p>{b.address}</p>
          {canAssign && drivers.data ?
            <Field label="Delivery staff" hint={!drivers.data.rows.length?'Assign delivery staff to this location in Team & access.':undefined}>
              <select disabled={busy} value={b.assigned_to ?? ''} onChange={e=>assign(b.id,Number(e.target.value)||null)}>
                <option value="">Unassigned</option>
                {b.assigned_to && !drivers.data.rows.some(d=>d.id===b.assigned_to) &&
                  <option disabled value={b.assigned_to}>{b.assigned_name || 'Unavailable'}</option>}
                {drivers.data.rows.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </Field> : !driver && b.assigned_name && <p>Assigned to {b.assigned_name}</p>}
          <div className="delivery-actions">
            {b.lat!=null && b.lng!=null && <Button size="sm" onClick={()=>setTrip(trip===b.id?undefined:b.id)}>{trip===b.id?'Close map':'Live map'}</Button>}
            <a target="_blank" rel="noreferrer" href={'https://www.google.com/maps/dir/?api=1&travelmode=driving&dir_action=navigate&destination='+
              encodeURIComponent(b.lat!=null && b.lng!=null?b.lat+','+b.lng:b.address)}>Start in Google Maps</a>
          </div>
          {trip===b.id && b.lat!=null && b.lng!=null && <Suspense fallback={<p>Loading map…</p>}><TripMap lat={b.lat} lng={b.lng}/></Suspense>}
          <p>{b.service_name}{b.instructions && ' · '+b.instructions}</p>
          <div className="delivery-actions">
            {can('edit') && b.state==='REQUESTED' && <Button tone="primary" disabled={busy} onClick={()=>act(b,'ACCEPT')}>{t('Confirm pickup')}</Button>}
            {receive && b.state==='ACCEPTED' && <Button tone="primary" disabled={busy} onClick={()=>submit(()=>receive(b))}>{t('Receive laundry')}</Button>}
            {driver && b.state==='ACCEPTED' && <p>Bring the laundry to the counter for check-in.</p>}
            {!driver && can('edit') && !b.order_id && <Button disabled={busy} onClick={()=>act(b,'CANCEL')}>{t('Cancel pickup')}</Button>}
            {can('edit') && b.state==='LINKED' && b.order_status==='READY' && <Button tone="primary" disabled={busy} onClick={()=>act(b,'DISPATCH')}>{t('Send for delivery')}</Button>}
            {b.order_id && (driver ? b.state==='DISPATCHED' : can('orders')) && <Button onClick={()=>{openOrder(b.order_id!);}}>{b.state==='DISPATCHED'?t('Hand over'):t('Open order')}</Button>}
          </div>
        </section>)}
        {(total>30 || offset>0) && <div className="row-between">
          <Button disabled={!offset} onClick={()=>setOffset(offset-30)}>{t('Previous')}</Button>
          <Button disabled={offset+30>=total} onClick={()=>setOffset(offset+30)}>{t('Next')}</Button>
        </div>}
      </div>;
}

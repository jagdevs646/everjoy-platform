import { Button, Field, Switch } from '../../packages/web/ui';
import { durationLabel, type PickupSchedule, type PickupSlot } from '../../packages/shared/store-hours';

export function PickupSettings({value:s,onChange,scheduled}:{
  value:PickupSchedule;onChange:(v:PickupSchedule)=>void;scheduled:boolean
}){
  const update=(patch:Partial<PickupSchedule>)=>onChange({...s,...patch});
  const setSlot=(index:number,slot:PickupSlot)=>update({slots:s.slots.map((old,i)=>i===index?slot:old)});
  function numberField(key:'lead'|'perKm'|'within'|'interval',label:string,min:number,max:number){
    return <Field label={label}><input type="number" required min={min} max={max} step={key==='perKm'?0.1:1}
      value={Number.isFinite(s[key])?s[key]:''} onChange={e=>update({[key]:e.target.valueAsNumber})}/></Field>;
  }
  return <section className="ad-card settings-group pickup-settings">
    <h2>Home pickup times</h2>
    <p className="small muted">{scheduled?'Pickups follow counter hours and working days.':'Set home pickups separately from laundry counter visits.'} Changes apply to new requests.</p>
    <Field label="Pickup schedule"><select value={s.mode} onChange={e=>update({
      mode:e.target.value as PickupSchedule['mode'],
      slots:s.slots.filter(slot=>slot.start && slot.end!==''),
      interval:Number.isFinite(s.interval)?s.interval:30,
      lead:Number.isFinite(s.lead)?s.lead:30,
      within:Number.isFinite(s.within)?s.within:60
    })}>
      <option value="interval">Regular intervals</option>
      <option value="custom">Fixed times and windows</option>
      <option value="within">Pickup within a time limit</option>
    </select></Field>
    {s.mode==='interval' && numberField('interval','Minutes between pickups',5,720)}
    {s.mode==='custom' && <>
      <div className="pickup-slots">
        {s.slots.map((slot,i)=><div className="pickup-row" key={i}>
          <Field label={slot.end===undefined?'Time':'From'}><input aria-label={'Start '+(i+1)} type="time" required value={slot.start} onChange={e=>setSlot(i,{...slot,start:e.target.value})}/></Field>
          {slot.end!==undefined && <Field label="To"><input aria-label={'End '+(i+1)} type="time" required value={slot.end} onChange={e=>setSlot(i,{...slot,end:e.target.value})}/></Field>}
          <Button type="button" size="sm" tone="plain" aria-label={'Remove pickup '+(i+1)} onClick={()=>update({slots:s.slots.filter((_,j)=>j!==i)})}>Remove</Button>
        </div>)}
      </div>
      <div className="pickup-actions">
        <Button type="button" size="sm" icon="plus" disabled={s.slots.length>=96} onClick={()=>update({slots:[...s.slots,{start:''}]})}>Add time</Button>
        <Button type="button" size="sm" icon="plus" disabled={s.slots.length>=96} onClick={()=>update({slots:[...s.slots,{start:'',end:''}]})}>Add window</Button>
      </div>
    </>}
    {s.mode==='within'?<>
      <div className="pickup-actions">{[30,60,120,1440].map(n=>
        <Button key={n} type="button" size="sm" tone={s.within===n?'primary':'quiet'} aria-pressed={s.within===n}
          onClick={()=>update({within:n})}>{durationLabel(n)}</Button>)}</div>
      {numberField('within','Pickup within (minutes)',1,1440)}
      <p className="small muted">The deadline starts when the order is placed. Travel must fit within this limit and opening hours.</p>
    </>:numberField('lead','Minimum notice (minutes)',0,1440)}
    {numberField('perKm','Travel time per km (minutes)',0,60)}
    <p className="small muted">Straight-line distance uses the nearest active pickup location with a map pin. {s.mode!=='within'?'Travel time is added to minimum notice. ':''}Set location pins in Workspaces.</p>
    <Switch label="Require map pins" checked={s.requirePin} onChange={requirePin=>update({requirePin})}
      hint="Without this, missing pins mean no extra travel time."/>
  </section>;
}

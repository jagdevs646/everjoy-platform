export type Hours = {store_open:string;store_close:string;store_days:number[]};
export type CounterOverride = {state:'OPEN'|'CLOSED';until:string};
export type CounterAvailability = {open:boolean;scheduled:boolean;override:CounterOverride|null;opensAt?:string;timezone:string;paused:boolean};
export const defaultCounterHours:Hours={store_open:'08:00',store_close:'19:00',store_days:[1,2,3,4,5,6]};
export const weekdays=['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
export function openDay(s:Hours,day:string){
  return s.store_days.includes(new Date(day+'T12:00Z').getUTCDay()||7);
}
export function withinHours(s:Hours,day:string,time:string){
  return openDay(s,day) && (s.store_open===s.store_close || (time>=s.store_open && time<s.store_close));
}
export function clock(t:string){
  const h=Number(t.slice(0,2));
  return (h%12||12)+t.slice(2)+(h<12?' AM':' PM');
}
export function hoursLabel(s:Hours){
  const names=weekdays.filter((_,i)=>s.store_days.includes(i+1));
  const days=names.length===7?'Daily':names.length===6&&!s.store_days.includes(7)?'Mon–Sat':names.join(', ');
  return days+' · '+(s.store_open===s.store_close?'24 hours':clock(s.store_open)+'–'+clock(s.store_close));
}

// Calendar days and current time must both use the outlet's time zone.
export function nextOpening(s:Hours,today:string,time:string){
  const day=new Date(today+'T12:00Z');
  const start=s.store_open===s.store_close?'00:00':s.store_open;
  for(let i=0;i<=7;i++){
    const date=day.toISOString().slice(0,10);
    if((i>0 || time<start) && openDay(s,date)) return {date,time:start};
    day.setUTCDate(day.getUTCDate()+1);
  }
}

export type PickupSlot={start:string;end?:string};
export type PickupSchedule={
  mode:'interval'|'custom'|'within';
  interval:number;lead:number;within:number;perKm:number;requirePin:boolean;
  slots:PickupSlot[];
};
export type PickupOptions={
  days:{day:string;slots:PickupSlot[]}[];
  within?:number;
  travel:number;
  distance:number|null;
  lead:number;
  message?:string;
};
export function durationLabel(minutes:number){
  if(minutes===1440) return '1 day';
  const h=Math.floor(minutes/60),m=minutes%60;
  return [h && (h===1?'1 hour':h+' hours'),m && m+' min'].filter(Boolean).join(' ');
}

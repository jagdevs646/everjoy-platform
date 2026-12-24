import {openDay, type Hours, type PickupOptions, type PickupSchedule, type PickupSlot} from '../../packages/shared/store-hours.js';
import {db} from './db.js';
import {addDays,dayKey,localDateTimeIso} from './util.js';
import {currentWorkspace,outsideWorkspace} from './workspace-context.js';

type Pin={lat:number;lng:number};
type Address={lat?:number|null;lng?:number|null};
export function distanceKm(a:Pin,b:Pin){
  const rad=Math.PI/180;
  const h=Math.sin((a.lat-b.lat)*rad/2)**2+
    Math.cos(a.lat*rad)*Math.cos(b.lat*rad)*Math.sin((a.lng-b.lng)*rad/2)**2;
  return 12742*Math.asin(Math.sqrt(Math.min(1,h)));
}

// Only use outlet pins for travel estimates. The account, prices, hours and
// staff responsible for this booking stay in the customer's own workspace.
async function nearest(a:Pin){
  const w=currentWorkspace();
  const stores=await outsideWorkspace(()=>db.all<Pin>(`SELECT w.lat,w.lng FROM workspaces w
    WHERE w.status='ACTIVE' AND w.deleted_at IS NULL AND w.lat IS NOT NULL AND w.lng IS NOT NULL
    AND (w.id=? OR (w.kind='RETAIL' AND NOT EXISTS (
      SELECT 1 FROM workspace_settings s WHERE s.workspace_id=w.id AND
      ((s.key='home_delivery' AND s.value='false') OR (s.key='delivery_selected_only' AND s.value='true'))
    )))`,[w.id]));
  return stores.length ? Math.min(...stores.map(p=>distanceKm(a,p))) : null;
}

const minutes=(t:string)=>Number(t.slice(0,2))*60+Number(t.slice(3));
const time=(m:number)=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
const localTime=(date:Date)=>date.toLocaleTimeString('en-GB',{timeZone:currentWorkspace().timezone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'});

export function scheduleOptions(s:PickupSchedule,hours:Hours|undefined,km:number|null,now=new Date()):PickupOptions {
  const travel=Math.ceil((km??0)*s.perKm);
  const lead=s.mode==='within'?0:s.lead;
  const result:PickupOptions={days:[],travel,lead,distance:km===null?null:Math.round(km*10)/10};
  const today=dayKey(now);
  const limited=hours && hours.store_open!==hours.store_close;
  const from=limited?minutes(hours.store_open):0;
  const until=limited?minutes(hours.store_close):1440;
  const earliest=now.getTime()+(lead+travel)*60000;
  if(s.mode==='within'){
    result.within=s.within;
    // Round down so the deadline never exceeds the stated elapsed time.
    const latest=new Date(now.getTime()+s.within*60000);
    const last=dayKey(latest);
    for(const day of new Set([last,addDays(last,-1),today])){
      if(day<today || (hours && !openDay(hours,day))) continue;
      const m=Math.min(until-1,day===last?minutes(localTime(latest)):1439);
      if(m<from) continue;
      const start=time(m);
      const at=Date.parse(localDateTimeIso(day,start));
      if(at>=earliest && at>now.getTime() && at<=latest.getTime()){
        result.days.push({day,slots:[{start}]});
        return result;
      }
    }
    result.message=travel>s.within?'This address is too far for the pickup promise.':'No pickup fits the promised time during opening hours. Try again at opening.';
    return result;
  }
  const slots:PickupSlot[]=s.mode==='custom'?s.slots:[];
  if(s.mode==='interval') for(let m=from;m<until;m+=s.interval) slots.push({start:time(m)});
  const first=new Date(Math.ceil(Math.max(earliest,now.getTime()+1)/60000)*60000);
  const firstDay=dayKey(first),firstTime=localTime(first);
  for(let i=0;i<=14;i++){
    const day=addDays(today,i);
    if(day<firstDay || (hours && !openDay(hours,day))) continue;
    const available=slots.filter(({start,end})=>minutes(start)>=from && minutes(start)<until &&
      (!end || minutes(end)<=until) && (day!==firstDay || start>=firstTime));
    if(available.length) result.days.push({day,slots:available});
  }
  if(!result.days.length) result.message='No available pickups in the next 14 days for this address.';
  return result;
}

export async function pickupOptions(s:PickupSchedule,hours:Hours|undefined,a:Address){
  const pinned=a.lat!=null && a.lng!=null;
  const km=pinned && (s.perKm || s.requirePin)?await nearest({lat:a.lat!,lng:a.lng!}):null;
  const options=scheduleOptions(s,hours,km);
  if(s.requirePin && km===null){
    options.days=[];
    options.message=pinned?'No pickup location is mapped. Contact the store.':'Edit this address and add a map pin to see pickup times.';
  }
  return options;
}

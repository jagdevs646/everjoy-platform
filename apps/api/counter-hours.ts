import {nextOpening,withinHours,type Hours,type CounterOverride} from '../../packages/shared/store-hours.js';
import {dayKey,localDateTimeIso} from './util.js';
import {currentWorkspace} from './workspace-context.js';

type CounterSettings=Hours & {store_hours_enabled:boolean; store_override:CounterOverride|null};

function timeAt(date:Date){
  return date.toLocaleTimeString('en-GB',{timeZone:currentWorkspace().timezone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
}

export function counterAvailability(settings:CounterSettings,now=new Date()){
  const workspace=currentWorkspace();
  const scheduled=workspace.kind==='RETAIL'||settings.store_hours_enabled;
  const override=settings.store_override && Date.parse(settings.store_override.until)>now.getTime() ? settings.store_override : null;
  const paused=workspace.status!=='ACTIVE';
  const start=override?.state==='CLOSED'?new Date(override.until):now;
  const day=dayKey(start),time=timeAt(start);
  const openAtStart=!scheduled||withinHours(settings,day,time);
  const open= !paused && (override ? override.state==='OPEN' : openAtStart);
  const next=!open&&!paused&&!openAtStart?nextOpening(settings,day,time):undefined;
  const opensAt=next?localDateTimeIso(next.date,next.time):
    !open&&!paused&&override?.state==='CLOSED'?override.until:undefined;
  return {open,scheduled,override,next,opensAt,timezone:workspace.timezone,paused};
}

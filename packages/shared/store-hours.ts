export type Hours = {store_open:string;store_close:string;store_days:number[]};
export const weekdays=['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
export function openDay(s:Hours,day:string){
  return s.store_days.includes(new Date(day+'T12:00Z').getUTCDay()||7);
}
export function withinHours(s:Hours,day:string,time:string){
  return openDay(s,day) && (s.store_open===s.store_close || (time>=s.store_open && time<s.store_close));
}
function clock(t:string){
  const h=Number(t.slice(0,2));
  return (h%12||12)+t.slice(2)+(h<12?' AM':' PM');
}
export function hoursLabel(s:Hours){
  const names=weekdays.filter((_,i)=>s.store_days.includes(i+1));
  const days=names.length===7?'Daily':names.length===6&&!s.store_days.includes(7)?'Mon–Sat':names.join(', ');
  return days+' · '+(s.store_open===s.store_close?'24 hours':clock(s.store_open)+'–'+clock(s.store_close));
}

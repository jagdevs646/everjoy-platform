import {fees,type Business,type Report} from '../../packages/shared/network';

export const num=(n:number)=>n.toLocaleString('en-IN',{maximumFractionDigits:2});
export const cash=(n:number)=>'₹'+(n/100).toLocaleString('en-IN',{minimumFractionDigits:n%100?2:0,maximumFractionDigits:2});
export const size=(bytes:number)=>bytes>=1073741824?num(bytes/1073741824)+' GB':num(bytes/1048576)+' MB';
export const date=(at:string)=>new Date(at).toLocaleString('en-IN',{day:'numeric',month:'short',hour:'numeric',minute:'2-digit'});
export const sum=<T,>(rows:T[],fn:(row:T)=>number)=>rows.reduce((n,r)=>n+fn(r),0);
export const hours=(r:Report)=>sum(r.usage,u=>['Web','App'].includes(u.kind)?u.total:0)/3600;
export const errors=(r:Report)=>sum(r.usage,u=>['Web','App'].includes(u.kind)?0:u.total);
export const received=(b:Business)=>sum(b.receipts,r=>r.voided?0:r.amount);
export const expected=(b:Business)=>b.plan&&b.report?fees(b.plan,b.report):null;
export function status(b:Business){
  if(!b.enabled)return 'Disabled';
  if(!b.last)return 'Pending';
  if(Date.now()-Date.parse(b.last)>15*60000)return 'Stale';
  return 'Connected';
}
export function alerts(b:Business){
  const r=b.report;
  const list:string[]=[];
  if(status(b)!=='Connected')list.push('Connection '+status(b).toLowerCase());
  if(!r)return list.concat('No report');
  if(b.reductions)list.push('Reported totals decreased · Check history');
  if(!b.plan)list.push('No fee agreement');
  if(r.shiftGap)list.push(cash(r.shiftGap)+' shift discrepancy');
  if(r.late)list.push(num(r.late)+' late');
  if(r.complaints)list.push(num(r.complaints)+' open complaint'+(r.complaints===1?'':'s'));
  if(errors(r))list.push(num(errors(r))+' errors');
  if(r.cancelled>0&&r.cancelled/(r.orders+r.cancelled)>.1)list.push('Cancellations over 10%');
  if(r.waived)list.push(cash(r.waived)+' waived');
  return list;
}
export const links={customer:'Customer website',staff:'Staff website',admin:'Admin website',app:'Customer app',staffApp:'Staff app',adminApp:'Admin app'};
export function exportReport(rows:Business[],period:string){
  const cell=(v:unknown)=>{
    const text=String(v??'');
    return '"'+(/^[\s]*[=+@-]/.test(text)&&typeof v==='string'?"'":'')+text.replaceAll('"','""')+'"';
  };
  const lines=[['Business','Month','Connection','Report time','Orders','Customers','Paid sales INR','Cancelled','Storage bytes','Active hours','Errors','Fee INR','Received INR','Balance INR','Shift discrepancy INR'],...rows.map(b=>{
    const r=b.report,e=expected(b);
    return [b.name,period,status(b),r?.generated,r?.orders,r?.customers,r&&r.paid/100,r?.cancelled,r?.databaseBytes,r&&hours(r).toFixed(2),r&&errors(r),e===null?null:e/100,received(b)/100,e===null?null:(e-received(b))/100,r&&r.shiftGap/100];
  })];
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob(['\ufeff'+lines.map(l=>l.map(cell).join(',')).join('\r\n')],{type:'text/csv'}));
  a.download='Everjoy-'+period+'.csv';
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),3000);
}

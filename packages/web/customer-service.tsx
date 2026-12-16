import {useState} from 'react';
import {api, Order} from './api';
import {useFormAction,useLoad} from './lib';
import {Button,ErrorNote,Loading,QrImage,Sheet} from './ui';

export function CustomerId(){
  const [open,setOpen]=useState(false);
  return <><Button icon="qr" size="sm" tone="primary" onClick={()=>setOpen(true)}>Show my ID</Button>
    {open && <Sheet title="Customer ID" size="sm" onClose={()=>setOpen(false)}><LiveId/></Sheet>}</>;
}
function LiveId(){
  const qr=useLoad(()=>api<{code:string}>('/me/retail/qr'),[],{every:30000});
  return <div className="stack" style={{justifyItems:'center'}}>
    {qr.error?<ErrorNote error={qr.error} retry={qr.reload}/>:qr.data?<QrImage text={qr.data.code} size={220} alt="Customer ID QR"/>:<Loading/>}
    <p>Show this code to staff to start a new order. It refreshes automatically.</p>
  </div>;
}
export function ServiceRating({orderId}:{orderId?:number}={}){
  const d=useLoad(()=>api<{rows:Order[]}>('/me/retail/unrated'+(orderId?'?order='+orderId:'')),[orderId],{every:30000});
  const [choice,setChoice]=useState<{id:number;stars:number}>();
  const {submit,error,busy}=useFormAction();
  const o=orderId?d.data?.rows.find(r=>r.id===orderId):d.data?.rows[0];
  if(!o) return null;
  const stars=choice?.id===o.id?choice.stars:0;
  return <section className="home-service">
    <h2>How was your service?</h2><p>{o.order_no} · {o.service_name}</p>
    <div className="delivery-actions">{[1,2,3,4,5].map(n=><button type="button" key={n} aria-label={n+' stars'} aria-pressed={n===stars}
      style={{fontSize:30,width:42,height:44,color:'var(--accent)'}} onClick={()=>setChoice({id:o.id,stars:n})}>{n<=stars?'★':'☆'}</button>)}</div>
    {error && <ErrorNote error={error} retry={d.reload}/>}
    <Button disabled={!stars} busy={busy} onClick={async()=>{
      if(await submit(()=>api('/me/retail/rate',{body:{id:o.id,stars}}),'Thanks for your feedback')) await d.reload();
    }}>Submit rating</Button>
  </section>;
}

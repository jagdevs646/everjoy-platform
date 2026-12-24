import {useLayoutEffect,useRef,useState} from 'react';
import {api, Order} from './api';
import {Button,ErrorNote,Loading,Sheet,Icon} from './ui';
import {useLoad,useFormAction,when,rupees} from './lib';
import type {InvoiceQuote} from './invoice';
import {states,taxes,type BillSnapshot} from '../shared/billing';
import {ServiceRating} from './customer-service';
import './styles/customer-bill.css';

type Detail=Order & InvoiceQuote & {bill?:BillSnapshot};
function model(o:Detail,store:string,name:string){
  const b=o.bill, p=b?.profile;
  const kind=p?.kind??'summary';
  const title={summary:'Bill summary',regular:'Tax invoice',unregistered:'Invoice',composition:'Bill of supply',exempt:'Bill of supply'}[kind];
  const status=o.status==='CANCELLED'?'Cancelled':o.payment_status==='PAID'?'Paid'+(o.paid_method?' via '+o.paid_method:''):o.payment_status==='DUE'?'Payment due':o.payment_status==='WAIVED'?'Waived':'No payment due';
  const lines=o.items.map(i=>({
    label:[i.service_name,i.garment].filter(Boolean).join(' · '),
    qty:i.unit==='KG'?i.weight_kg+' kg':i.clothes_count+' pc',
    rate:rupees(i.rate),value:i.amount,sac:p?.codes[i.service_id??0]||p?.sac||''
  }));
  const subtotal=o.subtotal??o.amount;
  if(!lines.length)lines.push({label:o.service_name||'Laundry',qty:o.weight_kg?o.weight_kg+' kg':o.clothes_count+' pc',rate:'—',value:subtotal,sac:''});
  const place=b?.place?states[b.place]+' ('+b.place+')':'';
  const tax=taxes(o.gst_amount??0,o.gst_rate??0,b??undefined);
  const totals:[string,number][]=[['Service total',subtotal]];
  if(o.express_fee)totals.push(['Express service',o.express_fee]);
  if(tax.length)totals.push(['Taxable value',Math.round((subtotal+(o.express_fee||0))*100)/100],...tax);
  const seller=[p?.legal||b?.store||store,p?.address,[states[p?.state||''],p?.pin].filter(Boolean).join(' · '),
    p?.gstin&&'GSTIN  '+p.gstin,p?.pan&&'PAN  '+p.pan,p?.cin&&'CIN  '+p.cin,p?.contact].filter(Boolean) as string[];
  const buyer=[b?.buyer||name,b?.address,b?.buyerGstin&&'GSTIN  '+b.buyerGstin,place&&'Place of supply — '+place,
    b?.delivery&&'Delivery — '+b.delivery].filter(Boolean) as string[];
  const notes:string[]=[];
  if(kind==='regular')notes.push('Tax payable under reverse charge — No');
  if(kind==='composition')notes.push('Composition taxable person, not eligible to collect tax on supplies.');
  if(kind==='summary')notes.push('Order summary only. This document is not a tax invoice.');
  if(o.status==='CANCELLED')notes.push('Cancelled order. Do not pay against this document.');
  if(p?.terms)notes.push('Terms — '+p.terms);
  return {title,status,lines,totals,seller,buyer,place,number:b?.number||o.order_no,date:b?.date||when(o.received_at,'date'),store:b?.store||store,
    order:o.order_no,amount:o.amount,kind,notes,signatory:p?.signatory,cancelled:o.status==='CANCELLED'};
}
export type BillModel=ReturnType<typeof model>;

export function CustomerInvoice({id,close,store,name}:{id:number;close:()=>void;store:string;name:string}){
  const d=useLoad(()=>api<Detail>('/me/orders/'+id),[id],{every:20000});
  const {busy,error,submit}=useFormAction();
  const [viewing,setViewing]=useState(false);
  const action=useRef<HTMLButtonElement>(null);
  const previousView=useRef(viewing);
  useLayoutEffect(()=>{
    if(previousView.current===viewing)return;
    previousView.current=viewing;
    action.current?.closest('.sheet-body')?.scrollTo(0,0);
    action.current?.focus({preventScroll:true});
  },[viewing]);

  const o=d.data;
  if(!o)return <Sheet title="Order summary" onClose={close}>{d.error?<ErrorNote error={d.error} retry={d.reload}/>:<Loading/>}</Sheet>;
  const m=model(o,store,name);
  const downloadLabel=m.kind==='summary'?'Download bill PDF':'Download invoice PDF';
  const download=()=>submit(async()=>{
    const {downloadBill}=await import('./invoice-pdf');
    await downloadBill(m,id);
  });
  return <Sheet title={viewing?m.title:'Order summary'} onClose={close} size="md">
    <div className="ej-bill">
      <header><div>
        <strong>{viewing?m.number:m.order}</strong>
        <small>{viewing?m.date:when(o.received_at,'full')}</small>
        {viewing && <small>Order {m.order} · {m.store}</small>}
      </div>
        <div><strong>{rupees(o.amount)}</strong><small>{m.status}</small></div></header>
      <div className="ej-bill-actions">
        <Button type="button" className="ej-bill-download" icon="download" busy={busy}
          aria-label={downloadLabel} title={downloadLabel} onClick={download}/>
        <Button type="button" ref={action} tone={viewing?'quiet':'primary'}
          icon={viewing?'back':undefined} onClick={()=>setViewing(!viewing)}>
          {viewing?'Back to order summary':'View invoice'}
        </Button>
      </div>
      {error && <ErrorNote error={error}/>}
      {viewing && <section className="ej-bill-parties" aria-label="Billing details">
        <div><h3>Supplier</h3><address>{m.seller.map((line,i)=><div key={i}>{line}</div>)}</address></div>
        <div><h3>Bill to</h3><address>{m.buyer.map((line,i)=><div key={i}>{line}</div>)}</address></div>
      </section>}
      <section><h3>Services</h3>
        {m.lines.map((r,i)=><div className="ej-item" key={i}>
          <i><Icon name="shirt" size={22}/></i>
          <span><b>{r.label}</b><small>{r.qty} × {r.rate}{r.sac?' · SAC '+r.sac:''}</small></span>
          <strong>{rupees(r.value)}</strong>
        </div>)}
      </section>
      <section><h3>Bill details</h3>
        {m.totals.map(([k,v])=><div className="ej-charge" key={k}><span>{k}</span><span>{rupees(v)}</span></div>)}
        <div className="ej-charge ej-total"><b>Bill total</b><b>{rupees(o.amount)}</b></div>
      </section>
      <section hidden={viewing}><h3>Order details</h3>
        <dl>{[['Order ID',m.order],['Payment',m.status],['Outlet',m.store],['Billed to',m.buyer[0]],['Place of supply',m.place],['Delivery address',o.bill?.delivery],
          ['Collected',o.delivered_at?when(o.delivered_at,'full'):''],[m.title+' no.',o.bill?.number]].map(([k,v])=>v?<div key={k}><dt>{k}</dt><dd>{v}</dd></div>:null)}</dl>
      </section>
      {viewing && (m.notes.length>0 || m.kind!=='summary') && <section className="ej-bill-notes" aria-label="Invoice notes">
        {m.notes.map(note=><p key={note}>{note}</p>)}
        {m.kind!=='summary' && <p>{m.signatory?m.signatory+' · ':''}Authorised signatory</p>}
      </section>}
      {o.status==='DELIVERED' && <div hidden={viewing}><ServiceRating orderId={id}/></div>}
    </div>
  </Sheet>;
}

import {api, Order, saveDownload} from './api';
import {Button,ErrorNote,Loading,Sheet} from './ui';
import {useLoad,useFormAction,when,rupees} from './lib';
import type {InvoiceQuote} from './invoice';

type Line=[string,string,string?];
function invoiceLines(o:Order & InvoiceQuote):Line[]{
  const lines:Line[]=o.items.map(i=>[
    [i.service_name,i.garment].filter(Boolean).join(' · '),rupees(i.amount),
    (i.unit==='KG'?i.weight_kg+' kg':i.clothes_count+' pcs')+' × '+rupees(i.rate)
  ]);
  if(!lines.length) lines.push([o.service_name||'Laundry',rupees(o.subtotal??o.amount)]);
  if(o.express_fee) lines.push(['Express',rupees(o.express_fee)]);
  if(o.gst_rate) lines.push(['GST ('+o.gst_rate+'%)',rupees(o.gst_amount)]);
  lines.push(['Total',rupees(o.amount)]);
  return lines;
}

export function CustomerInvoice({id,close,store,name}:{id:number;close:()=>void;store:string;name:string}){
  const d=useLoad(()=>api<Order & InvoiceQuote>('/me/orders/'+id),[id]);
  const {busy,error,submit}=useFormAction();
  const o=d.data;
  const header=o?[store,'Invoice · '+o.order_no,when(o.received_at,'date')+' · '+name,
    o.status==='CANCELLED'?'Cancelled':o.payment_status==='PAID'?'Paid · '+o.paid_method:o.payment_status==='DUE'?'Payment due':'No payment due']:[];
  const rows=o?invoiceLines(o):[];
  return <Sheet title="Invoice" onClose={close}>
    {!o?d.error?<ErrorNote error={d.error} retry={d.reload}/>:<Loading/>:
      <div className="stack">
        <section className="rate-card">
          <h2>{header[0]}</h2>
          {header.slice(1).map((line,i)=><p key={i}>{line}</p>)}
          {rows.map(([label,value,detail],i)=><div className="rate-row" key={i}>
            <span>{label}{detail && <small>{detail}</small>}</span><b>{value}</b>
          </div>)}
        </section>
        {error && <p role="alert">{error}</p>}
        <Button block tone="primary" busy={busy} onClick={()=>submit(()=>pdf(header,rows,id))}>Download PDF</Button>
      </div>}
  </Sheet>;
}

// Draw with the device fonts so Indian names and the rupee symbol survive PDF export.
async function pdf(header:string[],rows:Line[],id:number){
  const {jsPDF}=await import('jspdf');
  const doc=new jsPDF({unit:'pt',format:'a4'});
  const canvas=document.createElement('canvas');
  canvas.width=1190;canvas.height=1684;
  const ctx=canvas.getContext('2d')!;
  let y=0;
  function flush(){doc.addImage(canvas.toDataURL('image/jpeg',.94),'JPEG',0,0,595,842);}
  function start(){
    ctx.fillStyle='white';ctx.fillRect(0,0,1190,1684);
    ctx.fillStyle='#544196';ctx.fillRect(0,0,1190,18);
    ctx.font='bold 42px sans-serif';ctx.fillText('Everjoy Laundry',78,110);
    y=174;
  }
  function line(label:string,value='',bold=false){
    if(y>1570){flush();doc.addPage();start();}
    ctx.font=(bold?'bold ':'')+'30px sans-serif';
    ctx.fillStyle=bold?'#544196':'#252135';
    ctx.fillText(label,78,y,800);
    ctx.textAlign='right';ctx.fillText(value,1112,y,220);ctx.textAlign='left';y+=48;
  }
  start();
  header.forEach(s=>line(s));
  y+=40;
  for(const [i,[label,value,detail]] of rows.entries()){
    if(y>1510){flush();doc.addPage();start();line(header[1]);}
    line(label,value,i===rows.length-1);
    if(detail) line(detail);
    y+=18;
  }
  flush();
  await saveDownload(doc.output('blob'),'Everjoy-invoice-'+id+'.pdf');
}

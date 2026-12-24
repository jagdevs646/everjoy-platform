import { translate } from './i18n';
import { Fragment, useId, useRef, useState, type ReactNode } from 'react';
import type { Service } from './api';
import { rupees } from './lib';
import { Button, Field, IconButton } from './ui';
import {CardInput} from './basket-card';
import './styles/invoice.css';

export type InvoiceLine = { serviceId: number; weightKg: number; clothesCount: number; garment?: string; tagNo?: string; conditionNote?: string; careNote?: string };
export const blankLine = (serviceId = 0): InvoiceLine => ({ serviceId, weightKg: 0, clothesCount: 0 });
export type InvoiceItem = {
  line_no?: number; service_id?:number; service_name: string; garment?: string | null; unit: 'KG' | 'PIECE'; rate: number;
  weight_kg: number; clothes_count: number; amount: number; tag_no?: string | null;
  condition_note?: string; care_note?: string;
};
export type InvoiceQuote = {
  items: InvoiceItem[];
  subtotal: number; express_fee: number; gst_rate: number; gst_amount: number; amount: number;
};

export function InvoiceItems({ services, items, onChange, basket, quick=false }: {
  quick?:boolean; services:Service[]; items:InvoiceLine[]; onChange:(items:InvoiceLine[])=>void; basket:ReactNode;
}){
  const title=useId();
  const focusLine=useRef<number|null>(null);
  const addButton=useRef<HTMLButtonElement>(null);
  const rowKeys=useRef<number[]>([]);
  const nextKey=useRef(0);
  while(rowKeys.current.length<items.length)rowKeys.current.push(nextKey.current++);
  const [expanded,setExpanded]=useState<number>();
  const edit=(index:number,line:InvoiceLine)=>onChange(items.map((old,i)=>i===index?line:old));
  const remove=(index:number)=>{
    rowKeys.current.splice(index,1);
    onChange(items.filter((_,i)=>i!==index));
    setExpanded(current=>current===index?undefined:current!==undefined&&current>index?current-1:current);
    addButton.current?.focus();
  };
  return <section className="invoice-items" aria-labelledby={title}>
    <h2 id={title}>{translate('Services & baskets')}</h2>
    {basket}
    <div className="invoice-items-scroll" role="region" aria-label="Service lines" tabIndex={0}>
      <table className="invoice-line-table">
        <thead><tr>
          <th scope="col">Service / garment</th>
          <th scope="col">Kg</th>
          <th scope="col">Pieces</th>
          <th scope="col">Basket</th>
          <th scope="col"><span className="sr-only">Actions</span></th>
        </tr></thead>
        <tbody>{items.map((line,index)=>{
          const service=services.find(s=>s.id===line.serviceId);
          const garments=service?.garment_rates??[];
          const open=expanded===index;
          const separate=line.tagNo!==undefined;
          const id=title+'-line-'+index;
          return <Fragment key={rowKeys.current[index]}>
            <tr className="invoice-service-row">
              <td>
                <select required aria-label={'Service '+(index+1)} value={line.serviceId||''}
                  onChange={e=>edit(index,{...blankLine(Number(e.target.value)),tagNo:line.tagNo})}
                  ref={input=>{if(input&&focusLine.current===index){focusLine.current=null;input.focus();}}}>
                  <option value="" disabled>{translate('Choose a service')}</option>
                  {services.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
                {!!garments.length&&<select className="garment-select" required aria-label={'Garment for service '+(index+1)}
                  value={line.garment||''} onChange={e=>edit(index,{...line,garment:e.target.value})}>
                  <option value="" disabled>{translate('Choose a garment')}</option>
                  {garments.map(g=><option key={g.name} value={g.name}>{g.name} · {rupees(g.rate)}</option>)}
                </select>}
              </td>
              <td>{service?.unit==='KG'?<input type="number" required inputMode="decimal" min="0.01" max="50" step="0.01"
                aria-label={'Weight (kg) for service '+(index+1)} value={line.weightKg||''}
                onChange={e=>edit(index,{...line,weightKg:Number(e.target.value)})}/>:<span className="muted">–</span>}</td>
              <td>{service?<input type="number" required inputMode="numeric" min="1" max="300" step="1"
                aria-label={'Pieces for service '+(index+1)} value={line.clothesCount||''}
                onChange={e=>edit(index,{...line,clothesCount:Number(e.target.value)})}/>:<span className="muted">–</span>}</td>
              <td>{service&&<Button type="button" tone="plain" size="sm" icon="tag" aria-expanded={open} aria-controls={id}
                aria-label={'Basket and notes for service '+(index+1)}
                onClick={()=>setExpanded(open?undefined:index)}>
                {separate?line.tagNo||'Enter card':'Default'}{line.conditionNote||line.careNote?' •':''}
              </Button>}</td>
              <td>{items.length>1&&<IconButton className="invoice-line-remove" type="button" icon="x"
                label={translate('Remove service {value1}',{value1:index+1})} onClick={()=>remove(index)}/>}</td>
            </tr>
            {service&&(open||separate)&&<tr id={id} hidden={!open} className="invoice-detail-row">
              <td colSpan={5}>
                <div className="invoice-line-details">
                  <div className="invoice-line-card">
                    {separate?<>
                      <b>{translate('Basket card for this service')}</b>
                      <CardInput value={line.tagNo??''} label={'Separate basket card for service '+(index+1)}
                        onChange={tagNo=>edit(index,{...line,tagNo})}/>
                      <Button type="button" tone="plain" size="sm" onClick={()=>edit(index,{...line,tagNo:undefined})}>{translate('Use default')}</Button>
                    </>:<Button type="button" size="sm" icon="tag" onClick={()=>edit(index,{...line,tagNo:''})}>{translate('Use a separate card')}</Button>}
                  </div>
                  {quick&&<div className="quick-quantities" aria-label={'Preset quantities for service '+(index+1)}>
                    {service.unit==='KG'&&<div>{[5,7,10].map(n=><button type="button" key={n} aria-pressed={line.weightKg===n}
                      onClick={()=>edit(index,{...line,weightKg:n})}>{n} kg</button>)}</div>}
                    <div>{[10,15,20,25].map(n=><button type="button" key={n} aria-label={n+' pieces'} aria-pressed={line.clothesCount===n}
                      onClick={()=>edit(index,{...line,clothesCount:n})}>{n}</button>)}</div>
                  </div>}
                  <details className="invoice-line-notes">
                    <summary>{translate('Garment notes')}{line.conditionNote||line.careNote?' •':''}</summary>
                    <div>
                      <Field label={translate('Condition at drop-off')}><textarea rows={2} maxLength={200} value={line.conditionNote||''}
                        onChange={e=>edit(index,{...line,conditionNote:e.target.value})}/></Field>
                      <Field label={translate('Care instructions')}><textarea rows={2} maxLength={200} value={line.careNote||''}
                        onChange={e=>edit(index,{...line,careNote:e.target.value})}/></Field>
                    </div>
                  </details>
                </div>
              </td>
            </tr>}
          </Fragment>;
        })}</tbody>
      </table>
    </div>
    <div className="invoice-items-actions">
      <Button ref={addButton} type="button" icon="plus" disabled={items.length>=30} onClick={()=>{
        focusLine.current=items.length;
        onChange([...items,blankLine()]);
      }}>{translate('Add another service')}</Button>
    </div>
  </section>;
}

export function InvoiceSummary({ quote,tabular=false }: { quote: InvoiceQuote | null;tabular?:boolean }) {
  return <section className={'counter-invoice'+(tabular?' counter-invoice-tabular':'')} aria-label={translate("Invoice")} aria-live="polite">
    <h2>{translate("Invoice")}</h2>
    {!quote ? <p>{translate("Enter service quantities to see the bill.")}</p> : <>
      {tabular?<table className="counter-invoice-table">
        <thead><tr><th scope="col">Service</th><th scope="col">Qty</th><th scope="col">Rate</th><th scope="col">Amount</th></tr></thead>
        <tbody>{quote.items.map((line,i)=><tr key={i}>
          <td>{line.service_name}{line.garment&&' · '+line.garment}{line.tag_no&&<small>{translate('Card {value1}',{value1:line.tag_no})}</small>}</td>
          <td>{line.unit==='KG'?line.weight_kg+' kg':line.clothes_count+' pc'}</td>
          <td>{rupees(line.rate)}</td>
          <td><b>{rupees(line.amount)}</b></td>
        </tr>)}</tbody>
      </table>:<ul>{quote.items.map((line, i) => <li key={i}><span>{line.service_name}{line.garment && ' · ' + line.garment}
        <small>{line.unit === 'KG' ? line.weight_kg + ' kg' : line.clothes_count + ' pcs'} × {rupees(line.rate)}{line.tag_no ? translate(" · Card {value1}", { value1: line.tag_no }) : ''}</small></span><b>{rupees(line.amount)}</b></li>)}</ul>}
      <dl><div><dt>{translate("Service subtotal")}</dt><dd>{rupees(quote.items.reduce((sum, line) => sum + Number(line.amount), 0))}</dd></div>
        {!!quote.express_fee && <div><dt>{translate("Express")}</dt><dd>{rupees(quote.express_fee)}</dd></div>}
        <div><dt>{translate("GST (")}{quote.gst_rate}%)</dt><dd>{rupees(quote.gst_amount)}</dd></div>
        <div className="invoice-total"><dt>{translate("Total bill")}</dt><dd>{rupees(quote.amount)}</dd></div>
      </dl>
    </>}
  </section>;
}

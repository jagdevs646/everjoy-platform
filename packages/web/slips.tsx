import type {InvoiceQuote} from './invoice';
import type {ReactNode} from 'react';
import type {BasketSlip,Order} from './api';
import {StatusPill,isAwaiting} from './ui';
import {translate as t} from './i18n';
import './styles/slips.css';

export function sameBasketSelection(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every(tag => right.includes(tag));
}

export function basketScope<T extends Order & Partial<InvoiceQuote>>(o:T, selected:BasketSlip[]):T {
  return {...o,tag_no:selected[0].tag,basket_cards:selected.map(s=>s.tag).join(', '),
    clothes_count:selected.reduce((n,s)=>n+s.count,0),weight_kg:selected.reduce((n,s)=>n+s.weight,0),
    service_name:selected.map(s=>s.services).join(', '),
    items:o.items?.filter(line=>selected.some(s=>s.tag===(line.tag_no||o.tag_no)))};
}

export function SlipList({o,controls}:{o:Pick<Order,'slips'|'delivery_state'>;controls?:(s:BasketSlip)=>ReactNode}){
  if(!o.slips?.length)return null;
  return <span className="basket-slips">
    {!controls && <b className="basket-list-label">{t('Basket progress')}</b>}
    {o.slips.map(s=>
    <span className="basket-slip" key={s.tag}>
      <span><b>{t('Card')} {s.tag}</b><small>{s.services} · {s.count} pc{s.weight>0?' · '+s.weight+' kg':''}</small></span>
      <StatusPill status={s.status} delivery={o.delivery_state} awaiting={!s.received && s.status==='RECEIVED'}/>
      {controls?.(s)}
    </span>)}</span>;
}

export function OrderProgressLabel({o}:{o:Order}){
  const slips=o.slips??[];
  if(slips.some(s=>s.status!==o.status)){
    const ready=slips.filter(s=>s.status==='READY').length;
    const out=slips.filter(s=>s.status==='DELIVERED').length;
    if(ready)return <span className="pill st-ready">{ready} of {slips.length} {o.delivery_state==='DISPATCHED'?'out for delivery':'ready'}</span>;
    if(out)return <span className="pill st-ready">{out} of {slips.length} returned</span>;
    return <span className="pill">{slips.length} baskets · In progress</span>;
  }
  return <StatusPill status={o.status} delivery={o.delivery_state} awaiting={isAwaiting(o)}/>;
}

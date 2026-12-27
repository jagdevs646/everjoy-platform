import {OrderProgressLabel,SlipList} from '../../packages/web/slips';
import {useEffect, useState} from 'react';
import {api, type Order} from '../../packages/web/api';
import {translate as t} from '../../packages/web/i18n';
import {go, kg, plural, rupees, useLoad, when} from '../../packages/web/lib';
import {Button, Empty, ErrorNote, Icon, Loading, PayPill} from '../../packages/web/ui';

type Group = 'all' | 'active' | 'ready' | 'completed';
type History = {rows:Order[]; total:number; counts?:Record<Group,number>};
const pageSize=30;

export function MyOrders({retail}:{retail:boolean}) {
  const [search,setSearch]=useState('');
  const [query,setQuery]=useState('');
  const [day,setDay]=useState('');
  const [group,setGroup]=useState<Group>('all');
  const [offset,setOffset]=useState(0);
  useEffect(()=>{
    const timer=setTimeout(()=>{setOffset(0);setQuery(search.trim())},250);
    return ()=>clearTimeout(timer);
  },[search]);
  const params=new URLSearchParams({limit:String(pageSize),offset:String(offset),search:query,group});
  // Search the same local calendar day shown on the order, including DST changes.
  if(day){
    const date=new Date(day+'T00:00:00');
    params.set('from',date.toISOString());
    date.setDate(date.getDate()+1);
    params.set('until',date.toISOString());
  }
  const path='/me/orders?'+params;
  const list=useLoad(()=>api<History>(path),[path],{every:30000});
  const {rows,total,counts}=list.data??{rows:[],total:0};
  const filters:[Group,string][]=retail ? [['all','All'],['ready','Ready'],['completed','Completed']]
    : [['all','All'],['active','At counter'],['completed','Handed over']];
  return <div className="st-page order-history">
    <header className="row-between"><h1>{t('My orders')}</h1>
      {!retail && <label className="history-date"><Icon name="clock" size={16}/>{day?when(day+'T12:00:00','date'):t('Date')}
        <input type="date" aria-label={t('Order date')} value={day} onChange={e=>{setDay(e.target.value);setOffset(0)}}/>
      </label>}
    </header>
    {day && <button className="link-btn" onClick={()=>{setDay('');setOffset(0)}}>{t('Clear date')}</button>}
    <label className="catalog-search"><Icon name="search" size={20}/>
      <input type="search" maxLength={80} placeholder={t(retail?'Search order, card, service or garment':'Search order, card or service')}
        aria-label={t('Search your laundry orders')} value={search} onChange={e=>setSearch(e.target.value)}/>
    </label>
    <div className="customer-filters" role="group" aria-label={t('Order status')}>
      {filters.map(([key,label])=><button key={key} aria-pressed={group===key} onClick={()=>{setGroup(key);setOffset(0)}}>
        {t(label)}{counts && ' ('+counts[key]+')'}
      </button>)}
    </div>
    {list.error?<ErrorNote error={list.error} retry={list.reload}/>:list.loading?<Loading/>:!rows.length ?
      <Empty title={t(query || day || group!=='all'?'No matching orders':'No orders yet')}>{t(query || day || group!=='all'?'Try a different search or filter.':'Your laundry history will show up here after your first drop-off.')}</Empty> :
      <ul className="order-cards">
        {rows.map(o=>{
          const OrderSummary = retail ? 'div' : 'button';
          return <li key={o.id}>
          <OrderSummary className="past-order" onClick={retail ? undefined : ()=>go('orders/slip/'+o.id)}>
            <span className="past-title"><b>{o.order_no}{retail && ' · '+rupees(o.amount)}</b>
              <small>{[when(o.received_at,'date'),o.service_name,retail && plural(o.clothes_count,'piece'),retail && o.weight_kg>0 && kg(o.weight_kg)].filter(Boolean).join(' · ')}</small>
            </span>
            <span className="past-status"><OrderProgressLabel o={o}/>{retail && <PayPill o={o}/>}</span>
            <SlipList o={o}/>
            {!retail && <>
              <span className="past-load"><span>{t('Items')}<b>{plural(o.clothes_count,'piece')}</b></span>
                {o.weight_kg>0 && <span>{t('Weight')}<b>{kg(o.weight_kg)}</b></span>}
              </span>
              <span className="past-payment">{o.within_kg>0 && !o.amount && o.status!=='CANCELLED'?t('Covered by Hostel plan'):t('Laundry slip')}
                {o.status==='CANCELLED'?<Icon name="next" size={16}/>:o.payment_status!=='NONE'?<PayPill o={o}/>:<b>{o.amount?rupees(o.amount):t('Free')}</b>}
              </span>
            </>}
          </OrderSummary>
          {retail && <div className="past-links">
            <button onClick={()=>go('orders/slip/'+o.id)}>{t('Laundry slip')}</button>
            <button onClick={()=>go('orders/invoice/'+o.id)}>{t('Bill & invoice')}</button>
          </div>}
        </li>})}
      </ul>}
    {offset>0 && <Button block onClick={()=>setOffset(offset-pageSize)}>{t('Newer orders')}</Button>}
    {offset+rows.length<total && <Button block onClick={()=>setOffset(offset+pageSize)}>{t('Show older orders')}</Button>}
  </div>;
}

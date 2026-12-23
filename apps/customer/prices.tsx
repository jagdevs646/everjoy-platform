import {useState} from 'react';
import type {Service} from '../../packages/web/api';
import {HomeDelivery} from '../../packages/web/delivery';
import {translate as t} from '../../packages/web/i18n';
import {kg, rupees} from '../../packages/web/lib';
import {Empty, Icon} from '../../packages/web/ui';

type Price = Pick<Service,'id'|'name'|'unit'|'rate'|'garment_rates'> & Partial<Pick<Service,'hosteler_rate'|'uses_allowance'>>;
type Line = {key:string; id:number; label:string; price:number; unit:'KG'|'PIECE'; included?:boolean};
type Group = {id:number; name:string; lines:Line[]};

function catalog(services:Price[], allowance?:number){
  const standard:Group={id:0,name:t(allowance!==undefined?'Hostel plan':'Laundry services'),lines:[]};
  const groups=[standard];
  for(const service of services){
    const {id,name,unit,garment_rates}=service;
    if(garment_rates?.length){
      groups.push({id,name,lines:garment_rates.map(g=>({
        key:id+':'+g.name,id,label:g.name,price:g.rate,unit:'PIECE'
      }))});
    } else {
      standard.lines.push({key:String(id),id,label:name,unit,
        price:allowance!==undefined ? service.hosteler_rate ?? service.rate : service.rate,
        included:allowance!==undefined && !!service.uses_allowance});
    }
  }
  return groups.filter(g=>g.lines.length);
}

export function Prices({services,workspace,retail,hours,allowance,express,pickup,address}:{
  services:Price[];workspace?:string;retail:boolean;hours:string;allowance?:number;
  express?:number;pickup:boolean;address?:string;
}){
  const groups=catalog(services,allowance);
  const lines=groups.flatMap(g=>g.lines);
  const long=lines.length>8;
  const [query,setQuery]=useState('');
  const [filter,setFilter]=useState<number>();
  const [quantities,setQuantities]=useState<Record<string,number>>({});
  const search=query.trim().toLowerCase();
  const visible=groups.filter(g=>filter===undefined || filter===g.id)
    .map(g=>({...g,lines:g.lines.filter(l=>(g.name+' '+l.label).toLowerCase().includes(search))}))
    .filter(g=>g.lines.length);
  const chosen=lines.filter(l=>quantities[l.key]>0);
  const total=chosen.reduce((sum,l)=>sum+Math.round(l.price*100)*quantities[l.key],0)/100;
  const amount=(unit:Line['unit'])=>chosen.reduce((n,l)=>l.unit===unit?n+quantities[l.key]:n,0);
  const weight=amount('KG'), pieces=amount('PIECE');
  const units=[weight && kg(weight),pieces && pieces+' pc'].filter(Boolean).join(' + ') || t('0 items');
  const instructions=chosen.map(l=>l.label+' × '+quantities[l.key]+(l.unit==='KG'?' kg':' pc')).join(', ');
  function change(line:Line,delta:number){
    setQuantities(current=>({...current,[line.key]:Math.max(0,(current[line.key]||0)+delta)}));
  }
  return <div className="st-page catalog">
    <header>
      <h1>{t('Services and prices')}</h1>
      <div>{retail ? <span><Icon name="clock" size={15}/>{hours}</span> : <span>{t('Campus rates')}{workspace && ' · '+workspace}</span>}
        {long && <b className="plan-badge">{lines.length} {t('services')}</b>}</div>
    </header>
    {long && <label className="catalog-search"><Icon name="search" size={19}/>
      <input type="search" placeholder={t('Search services and garments')} aria-label={t('Search services and garments')}
        value={query} onChange={e=>{setQuery(e.target.value);setFilter(undefined)}}/>
    </label>}
    {(retail || long) && groups.length>1 && <div className="customer-filters" role="group" aria-label={t('Services')}>
      <button aria-pressed={filter===undefined} onClick={()=>setFilter(undefined)}>{t('All')}{long && ' ('+lines.length+')'}</button>
      {groups.map(g=><button key={g.id} aria-pressed={filter===g.id} onClick={()=>{setFilter(g.id);setQuery('')}}>
        <Icon name={g.id?'shirt':'washer'} size={16}/>{g.id?g.name:t('Laundry')}{long && ' ('+g.lines.length+')'}
      </button>)}
    </div>}
    {!visible.length && <Empty icon="shirt" title={t(search?'No matching services':'No services available')}/>}
    {visible.map((g,index)=><details className="service-group" key={g.id+':'+filter+':'+!!search}
      open={!long || !!search || filter!==undefined || index<2}>
      <summary>{(!retail || long) && <Icon name={g.id?'shirt':retail?'washer':'building'} size={20}/>}
        <b>{g.name}</b>
        <small>{long || !retail ? g.lines.length+' '+t(g.id?'items':'services') : index===0?t('Tap + to estimate'):t('Per piece')}</small>
        <Icon name="next" size={16}/>
      </summary>
      {g.lines.map(line=>{
        const n=quantities[line.key]||0;
        const unit=line.unit==='KG'?'kg':'pc';
        const price=line.price?rupees(line.price):t('Free');
        return <div className="service-price" key={line.key}>
          <span><b>{line.label}</b>{line.included && !line.price && <span className="plan-badge">{t('Included')}</span>}
            {line.included && !!allowance && <small>{t('Plan allowance up to')} {kg(allowance)} {t('per order')}</small>}
            {retail && <small>{price} / {unit==='kg'?'kg':t('piece')}</small>}
          </span>
          {retail ? <div className="price-stepper">
            {n>0 && <><button aria-label={t('Remove')+' '+line.label} onClick={()=>change(line,-1)}><Icon name="minus" size={16}/></button><b>{n} {unit}</b></>}
            <button aria-label={t('Add')+' '+line.label+' · 1 '+unit} disabled={n>=(unit==='kg'?50:300)} onClick={()=>change(line,1)}>
              <Icon name="plus" size={16}/>{!n && '1 '+unit}</button>
          </div> : <b>{price}<small>{t(unit==='kg'?'per kg':'per piece')}</small></b>}
        </div>;
      })}
    </details>)}
    {express!==undefined && <p>{t('Express service')} · {rupees(express)} {t('per order')}</p>}
    {retail && lines.length>0 && <aside className="estimate-bar">
      <div aria-live="polite"><small>{t('Quick estimate')}</small><strong>{rupees(total)} · {units}</strong></div>
      <button disabled={!chosen.length} onClick={()=>setQuantities({})}>{t('Clear')}</button>
      {pickup && <HomeDelivery services={services} profileAddress={address} estimate={{serviceId:chosen[0]?.id,instructions}}/>}
    </aside>}
  </div>;
}

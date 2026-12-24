import {useEffect,useState} from 'react';
import {api} from './api';
import {translate} from './i18n';
import {useLoad} from './lib';
import {Button,Icon} from './ui';

type CardSeries = {prefix:string;suffix:string;from:number;to:number;pad:number};
type CardCheck = {card:string|null;ok:boolean;problem?:string;next_free:string|null};
const format=(series:CardSeries,number:string|number)=>series.prefix+String(Number(number)).padStart(series.pad,'0')+series.suffix;
const loose=(text:string)=>text.toUpperCase().replace(/[^\p{L}\p{N}]/gu,'');

function readFullCard(series:CardSeries[],text:string){
  const candidate=loose(text);
  const matches=series.flatMap((s,index)=>{
    const prefix=loose(s.prefix),suffix=loose(s.suffix);
    const middle=candidate.slice(prefix.length,candidate.length-suffix.length);
    if(!candidate.startsWith(prefix)||!candidate.endsWith(suffix)||!/^\d{1,9}$/.test(middle))return [];
    return [{index,number:String(Number(middle)),inRange:Number(middle)>=s.from&&Number(middle)<=s.to}];
  });
  return matches.find(match=>match.inRange)??matches[0];
}

/** Every basket uses the same series rules. Full card labels can also be pasted or scanned. */
export function CardInput({value,onChange,exceptOrderId=0,autoFocus,label}:{
  value:string;onChange:(card:string)=>void;exceptOrderId?:number;autoFocus?:boolean;label?:string;
}){
  const config=useLoad(()=>api<{required:boolean;series:CardSeries[]}>('/ops/cards/series'),[]);
  const series=config.data?.series??[];
  const [index,setIndex]=useState(0);
  const [text,setText]=useState(value);
  const [result,setResult]=useState<{key:string;check?:CardCheck;failed?:boolean}>();
  const selected=series[index];
  const digits=/^\d{1,9}$/;
  const affix=!!selected&&(!text||digits.test(text));
  const card=selected&&digits.test(text)?format(selected,text):text.trim().toUpperCase();
  const query=new URLSearchParams({card,except:String(exceptOrderId),...(selected?{series:String(index)}:{})}).toString();
  // Normalize a previously saved full label once the series are loaded.
  useEffect(()=>{
    if(!config.data)return;
    const hit=readFullCard(config.data.series,value);
    if(hit){
      setIndex(hit.index);
      setText(hit.number);
    }
    // The initial value belongs to this input for its lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[config.data]);
  useEffect(()=>{
    if(!config.data)return;
    let current=true;
    const timer=window.setTimeout(()=>{
      api<CardCheck>('/ops/cards/check?'+query)
        .then(check=>{if(current)setResult({key:query,check});})
        .catch(()=>{if(current)setResult({key:query,failed:true});});
    },250);
    return ()=>{current=false;window.clearTimeout(timer);};
  },[config.data,query]);

  function change(raw:string,seriesIndex=index){
    const value=raw.toUpperCase().trimStart().slice(0,60);
    const hit=/^\d*$/.test(value)?undefined:readFullCard(series,value);
    const nextIndex=hit?.index??seriesIndex;
    const nextText=hit?.number??value;
    const next=series[nextIndex];
    setIndex(nextIndex);
    setText(nextText);
    onChange(next&&digits.test(nextText)?format(next,nextText):nextText.trim());
  }

  const latest=result?.key===query?result:undefined;
  const check=latest?.check;
  const status=card?(check?.ok?' good':check?.problem?' bad':''):'';
  const title=label??translate('Basket card no.');
  return <div className={'card-entry-wrap'+status}>
    {series.length>1&&<div className="card-series-pick" role="radiogroup" aria-label={title+' series'}>
      {series.map((s,i)=><button key={i} type="button" role="radio" aria-checked={i===index} className={i===index?'on':''}
        onClick={()=>change(text,i)}>{format(s,s.from)} – {format(s,s.to)}</button>)}
    </div>}
    <div className="card-entry">
      {affix&&selected.prefix&&<span className="card-affix">{selected.prefix}</span>}
      <input type="text" aria-label={title} value={text} onChange={e=>change(e.target.value)}
        inputMode={affix?'numeric':'text'} placeholder={selected?String(selected.from).padStart(selected.pad,'0'):'A1002'}
        maxLength={60} autoComplete="off" spellCheck={false} autoFocus={autoFocus} disabled={!config.data}
        aria-invalid={!!check?.problem}/>
      {affix&&selected.suffix&&<span className="card-affix">{selected.suffix}</span>}
    </div>
    <div className="card-status" aria-live="polite">
      {config.error?<Button type="button" size="sm" onClick={config.reload}>Reload card series</Button>:
        !config.data?<span className="muted">Loading card series…</span>:
        !card?<span className="muted">{selected?translate('Type the number on the card ({value1} – {value2}).',{
          value1:format(selected,selected.from),value2:format(selected,selected.to),
        }):translate('Type the no. on the card hung on this basket.')}</span>:
        check?.ok?<span className="ok"><Icon name="check" size={16}/>{check.card} is free.</span>:
        check?.problem?<span className="bad"><Icon name="alert" size={16}/>{check.problem}</span>:
        latest?.failed?<span className="muted">Availability could not be checked.</span>:
        <span className="muted">Checking {card}…</span>}
      {selected&&check?.next_free&&check.next_free!==check.card&&
        <button type="button" className="next-free" onClick={()=>change(check.next_free!)}>Use {check.next_free}</button>}
    </div>
  </div>;
}

export function DefaultBasketCard({value,onChange,required}:{
  value:string;onChange:(card:string)=>void;required?:boolean;
}){
  return <div className="invoice-default-card">
    <div><b>{translate('Default basket card')}</b><small>{required?translate('Every service needs a card.'):translate('Applies to services without a separate card.')}</small></div>
    <CardInput value={value} onChange={onChange}/>
  </div>;
}

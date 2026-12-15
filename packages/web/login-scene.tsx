import {useEffect, useState} from 'react';
import {Icon, type IconName} from './ui';
import {translate as t} from './i18n';
import './styles/login-scene.css';

type Feature = [IconName, string, string];
const stories = {
  welcome: [
    ['washer','Laundry, made simple.','Follow every wash from drop-off to pickup.'],
    ['qr','A slip in your pocket.','Check your item count and weight on your phone.'],
    ['bell','Know when it’s ready.','Get a reminder when it’s time to collect.']
  ],
  retail: [
    ['home','Pickup at your door.','Save your address and choose a pickup time.'],
    ['tag','See prices up front.','Compare rates by garment or by weight.'],
    ['list','Every order in one place.','Track your wash and download your invoice.']
  ],
  campus: [
    ['qr','Your ID, ready to scan.','Show your QR code at the campus counter.'],
    ['basket','Keep track of your plan.','See how many washes you have left this month.'],
    ['clock','Time your pickup.','Check collection hours and see when your laundry is ready.']
  ],
  admin: [
    ['chart','Every location in view.','Compare orders and revenue across campuses and stores.'],
    ['tag','Set prices once.','Assign services and rates to the locations you choose.'],
    ['users','Manage your team.','Choose who can work at each location.']
  ],
  staff: [
    ['scan','Scan at the counter.','Find an account and start a new order.'],
    ['washer','Follow each load.','Update orders as they move from washing to pickup.'],
    ['home','Plan your pickups.','View requests and get directions to each stop.']
  ]
} satisfies Record<string,Feature[]>;

export function LoginScene({kind}:{kind:keyof typeof stories}) {
  const [index,select]=useState(0);
  const [paused,pause]=useState(()=>matchMedia('(prefers-reduced-motion: reduce)').matches);
  const slides=stories[kind];
  const [icon,title,detail]=slides[index];
  useEffect(()=>{
    if(paused) return;
    const id=setInterval(()=>select(i=>(i+1)%slides.length),6000);
    return ()=>clearInterval(id);
  },[paused,slides]);
  return <aside className={'login-scene scene-'+kind} data-paused={paused} aria-label={t("Features")}>
    <div className="scene-visual" aria-hidden="true"><div className="scene-object"/><i key={index}><Icon name={icon} size={26}/></i></div>
    <div className="scene-caption">
      <div key={title}><strong>{t(title)}</strong><p>{t(detail)}</p></div>
      <div className="scene-controls">
        {slides.map(([,name],i)=><button key={name} type="button" aria-label={t(name)} aria-pressed={i===index} onClick={()=>{pause(true);select(i)}}/>)}
        <button type="button" aria-label={paused?'Play features':'Pause features'} onClick={()=>pause(!paused)}><svg viewBox="0 0 16 16" aria-hidden="true"><path d={paused?'M3 1L15 8L3 15Z':'M3 2H6V14H3Z M10 2H13V14H10Z'}/></svg></button>
      </div>
    </div>
  </aside>;
}

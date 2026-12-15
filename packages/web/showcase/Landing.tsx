import {ThemePicker} from '../theme-picker';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { translate as t } from '../i18n';
import { LanguagePicker } from '../language-picker';
import { Brand, Icon } from '../ui';
import fresh from './fresh.webp';
import home from './home.webp';
import slip from './slip.webp';
import orders from './orders.webp';
import retail from './retail.webp';
import retailSlip from './retail-slip.webp';
import './landing.css';

type SectionRef = RefObject<HTMLElement | null>;

function explore(section: SectionRef) {
  section.current?.focus({ preventScroll: true });
  section.current?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

function Gallery({ section, label, slides, customer, children }: {
  section: SectionRef;
  label: string;
  slides: [image: string, heading: string, copy: string][];
  customer?: boolean;
  children: ReactNode;
}) {
  const start = useRef<number | null>(null);
  const [index, setIndex] = useState(0);
  const [screen, title, description] = slides[index];
  const move = (step: number) => setIndex(i => (i + step + slides.length) % slides.length);
  return <section className={customer ? 'ej-gallery ej-retail' : 'ej-gallery'} ref={section} tabIndex={-1} aria-label={label}
    onKeyDown={e => { if (e.key === 'ArrowRight') move(1); if (e.key === 'ArrowLeft') move(-1); }}>
    <div className="ej-copy">
      <h2>{label}</h2>
      <div aria-live="polite" aria-atomic="true"><h3 key={title}>{title}</h3><p>{description}</p></div>
      <div className="ej-controls">
        <button aria-label={t('Previous')} onClick={() => move(-1)}>←</button>
        {slides.map(([, name], i) => <button key={i} aria-label={name} aria-pressed={index === i} onClick={() => setIndex(i)}/>)}
        <button aria-label={t('Next')} onClick={() => move(1)}>→</button>
      </div>
      <div className="ej-links">{children}</div>
    </div>
    <div className="ej-stage" onTouchStart={e => start.current = e.touches[0].clientX}
      onTouchEnd={e => {
        const dx = e.changedTouches[0].clientX - (start.current ?? e.changedTouches[0].clientX);
        if (Math.abs(dx) > 45) move(dx < 0 ? 1 : -1);
        start.current = null;
      }}>
      <span className="ej-orbit" aria-hidden="true"><Icon name={customer?'home':'building'} size={28}/></span>
      <img key={screen} src={screen} width="390" height="800" alt={title} loading="lazy"/>
      {customer && <small>{t('Sample order and prices')}</small>}
    </div>
  </section>;
}

export function Landing() {
  const campus = useRef<HTMLElement>(null);
  const customers = useRef<HTMLElement>(null);
  const studentLabel = t('Campus');
  const customerLabel = t('Retail');
  useEffect(()=>{
    if(!('IntersectionObserver' in window) || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const observer=new IntersectionObserver(entries=>{
      for(const entry of entries) if(entry.isIntersecting){
        entry.target.classList.add('ej-arrived');
        observer.unobserve(entry.target);
      }
    },{threshold:0.08});
    for(const el of [campus.current, customers.current]) if(el) observer.observe(el);
    return ()=>observer.disconnect();
  },[]);
  return <div className="ej-site">
    <header><Brand/>
      <LanguagePicker/><a className="ej-action" href="#/login">{t('Sign in')}</a>
    </header>

    <main>
      <section className="ej-hero">
        <div className="ej-intro">
          <div className="ej-kicker"><Icon name="washer" size={18}/> {t('Wash, fold & dry clean')}</div>
          <h1>{t('Laundry,')} <em>{t('made simple.')}</em></h1>
          <p>{t('Drop off at your campus counter or book a pickup from home. Track your laundry from the first wash to the final fold.')}</p>
          <div className="ej-links">
            <button className="ej-action" onClick={() => explore(campus)}>{studentLabel} <span aria-hidden="true">↓</span></button>
            <button className="ej-action ej-local" onClick={() => explore(customers)}>{customerLabel} <span aria-hidden="true">↓</span></button>
          </div>
        </div>
        <div className="ej-photo">
          <img src={fresh} alt=""/>
          <div className="ej-suds" aria-hidden="true"><i/><i/><i/><i/></div>
          <div className="ej-ready"><i><Icon name="check" size={21}/></i>{t('Ready for pickup')}</div>
        </div>
      </section>
      <OrderTrail/>
      <Gallery section={campus} label={studentLabel} slides={[
        [home, t('Your campus. Your counter.'), t('Find your hostel’s laundry office, collection hours and monthly allowance in Everjoy.')],
        [slip, t('A slip you can’t misplace.'), t('Your phone keeps the piece count, weight and pickup QR together. The counter sees the same order.')],
        [orders, t('Every wash has a record.'), t('Past orders stay in one place. If a shirt goes missing, you can point to the exact wash when you ask for help.')],
      ]}>
        <a className="ej-action" href="#/register">{t('Register with your student ID')}</a>
        <a href="#/claim">{t('Use a claim code')}</a>
      </Gallery>
      <Gallery customer section={customers} label={customerLabel} slides={[
        [retail, t('From everyday washes to dry cleaning.'), t('Book home pickup and delivery or stop by the store. Compare prices by weight or garment and download your invoice after service.')],
        [retailSlip, t('One slip for the whole order.'), t('See which services you chose, check the item count and show your pickup QR at the counter.')],
      ]}>
        <a className="ej-action" href="#/customer">{t('Create a customer account')}</a>
        <a href="#/login/retail">{t('Sign in')}</a>
      </Gallery>
    </main>
    <footer><Brand/><ThemePicker/></footer>
  </div>;
}


const steps=[
  ['basket','Received','Your digital slip records the weight and item count.'],
  ['washer','Washing','Check your order while your clothes are being cleaned.'],
  ['bell','Ready','Get a notification when your laundry is ready.'],
  ['check','Collected','Find your completed wash in My orders.']
] as const;

function OrderTrail(){
  const [selected,set]=useState(0);
  return <section className="ej-trail" aria-label={t('Order tracking')}>
    <div className="ej-track">
      {steps.map(([icon,name],i)=><button key={name} aria-pressed={i===selected} onClick={()=>set(i)}>
        <i><Icon name={icon} size={22}/></i>{t(name)}
      </button>)}
    </div>
    <div aria-live="polite"><span key={selected}>{t(steps[selected][2])}</span></div>
  </section>;
}

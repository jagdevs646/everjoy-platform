import {OrderProgressLabel,SlipList} from '../../packages/web/slips';
import type {CounterAvailability} from '../../packages/shared/store-hours';
import {MyOrders} from './order-history';
import {Prices} from './prices';
import { OrderChat } from '../../packages/web/order-chat';
import { eventLabel } from '../../packages/web/order-events';
import {apiUrl} from '../../packages/web/platform';
import {ThemePicker} from '../../packages/web/theme-picker';
import {CustomerInvoice} from '../../packages/web/customer-invoice';
import {CustomerId,ServiceRating} from '../../packages/web/customer-service';
import { HomeDelivery } from '../../packages/web/delivery';
import { PhoneNotificationSetting, usePhoneNotificationActions } from '../../packages/web/phone-notifications';
import { PhotoSource } from '../../packages/web/photo-source';
import { GarmentNotes } from '../../packages/web/garment-tags';
import type { InvoiceItem } from '../../packages/web/invoice';
import { translate, uiLocale } from '../../packages/web/i18n';
import { LanguagePicker } from '../../packages/web/language-picker';
import { FormEvent, ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Announcement, api, Complaint, Hostel, LaundryOffice, Notice, OtpStart, Order, Pending, Plan, Service, Student, Usage, User } from '../../packages/web/api';
import { ackLabel, isConfirmed, SignatureImage, useRotatingCode } from '../../packages/web/signoff';
import { ChangePassword } from '../../packages/web/change-password';
import { OtpStep } from '../../packages/web/auth';
import { isApp, serverAddress, sessionGeneration } from '../../packages/web/platform';
import { ago, back, firstName, go, kg, noteServerTime, plural, rupees, shrinkPhoto, toast, useAction, useFormAction, useLoad, useRoute, useScrollTop, when } from '../../packages/web/lib';
import { Avatar, Brand, Button, Empty, ErrorNote, Field, Icon, IconButton, IconName, Loading, PayPill, Photo, Progress, QrImage, Sheet, SlipQr, UpiQr, useNoScreenshots } from '../../packages/web/ui';

type MonthlyUsage = Usage & { baskets?:number[] };
type StudentHome = {
  workspace_name?: string;
  home_delivery?:boolean;
  workspace_id?: number;
  profile: Student; plan?: Plan; services?: Service[]; usage: MonthlyUsage; open: Order[]; due: number; unread: number; open_complaints: number; announcements: Announcement[];
  pending?: Pending;
  laundry_office?: LaundryOffice | null; laundry_offices_enabled?: boolean;
  info: { max_kg_per_order: number; counter_hours: string; counter_availability?:CounterAvailability; upi_id: string; upi_name: string; pay_before_pickup: boolean; express_enabled: boolean; express_fee: number;
    monthly_kg_limit: number; monthly_order_limit: number; allow_paid_extra?: boolean; extra_rate_per_kg: number; has_upi_qr?: boolean;
    dropoff_from?: string; dropoff_to?: string; pickup_from?: string; pickup_to?: string };
};
type CustomerProfile = Pick<Student,'id'|'name'|'mobile'|'photo'|'email'|'email_verified_at'> & {
  address: string; status: 'ACTIVE'; account_type:'CUSTOMER';
};
type CustomerService = Pick<Service,'id'|'name'|'unit'|'rate'> & { garment_rates?: {name:string;rate:number}[] };
type CustomerHome = Omit<StudentHome,'profile'|'usage'|'plan'|'info'|'services'|'laundry_office'|'laundry_offices_enabled'> & {
  services?: CustomerService[];
  profile: CustomerProfile;
  info: Pick<StudentHome['info'], 'counter_hours'|'counter_availability'|'upi_id'|'upi_name'|'has_upi_qr'|'pay_before_pickup'|'express_enabled'|'express_fee'|'dropoff_from'|'dropoff_to'|'pickup_from'|'pickup_to'>;
};
type Home = StudentHome | CustomerHome;
function isCustomerHome(home: Home): home is CustomerHome {
  return 'account_type' in home.profile && home.profile.account_type === 'CUSTOMER';
}
/** A copy saved by an older version of the app may not have the plan yet. */
const planOf = (h: StudentHome): Plan => h.plan ?? { hosteler: true, label: 'Hostel plan' };

/** "19:00" → "7:00 PM" */
const t12 = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };

const cacheKey = (id: number) => `ej-home-${id}`;
function readCache(id: number): Home | undefined { try { return JSON.parse(localStorage.getItem(cacheKey(id)) || 'null') ?? undefined; } catch { return undefined; } }
function writeCache(id: number, h: Home) { try { localStorage.setItem(cacheKey(id), JSON.stringify({...h,home_delivery:false})); } catch { /* storage full or blocked */ } }

export function StudentApp({ user, onSignOut, onUser, onSessionChange }: { user: User; onSignOut: () => void; onUser: (u: User) => void; onSessionChange: () => void }) {
  usePhoneNotificationActions();
  const parts = useRoute();
  const signingOut = useRef(false);
  // Home is polled so "Ready for pickup" shows up without a refresh. The last copy is kept
  // on the phone, so the slip QR still opens with weak network at the counter.
  const home = useLoad(async () => {
    const generation = sessionGeneration();
    const h = await api<Home & { server_time?: number }>('/me/home');
    if (signingOut.current || generation !== sessionGeneration()) throw new Error('Your account changed.');
    if (h.profile.id !== user.id || (h.workspace_id !== undefined && h.workspace_id !== user.workspace_id)) {
      onSessionChange();
      throw new Error('Your account changed.');
    }
    noteServerTime(h.server_time);
    writeCache(user.id, h);
    return h;
  }, [user.id, user.workspace_id], { every: 30_000 });
  // Cached Home data and older servers without a workspace ID can still show slips.
  const paymentScope = home.data?.workspace_id !== undefined && !home.error ? user : undefined;
  const data = home.data ?? readCache(user.id);
  const offline = !home.data && !!data && !!home.error;

  const signOut = () => {
    // The dashboard can still reload while the shell waits for the logout request.
    signingOut.current = true;
    try { localStorage.removeItem(cacheKey(user.id)); } catch { /* ignore */ }
    onSignOut();
  };

  // Codes the counter is waiting for. Checked every few seconds while the app is open, so the pop-up
  // appears as soon as staff take the order or press "Hand over".
  const [pending, setPendingRaw] = useState<Pending | undefined>(undefined);
  const pendingJson = useRef('');
  const keyOf = (r: Pending['requests'][number]) => `${r.order_id}:${r.kind}:${r.created_at}`;
  // Only re-render when the set of requests changed (polls usually return the same thing).
  const setPending = useCallback((p: Pending) => { const j = JSON.stringify((p.requests ?? []).map(keyOf)); if (j !== pendingJson.current) { pendingJson.current = j; setPendingRaw(p); } }, []);
  const asked = useRef(0);   // bumped on every answer: a poll that started before it is stale
  useEffect(() => { if (home.data?.pending?.requests) setPending(home.data.pending); }, [home.data, setPending]);
  useEffect(() => {
    if (!data) return;
    const t = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      const n = asked.current;
      api<Pending>('/me/pending').then(p => { if (n === asked.current) setPending(p); }).catch(() => {});
    }, 4000);
    return () => clearInterval(t);
  }, [!!data, setPending]);   // eslint-disable-line react-hooks/exhaustive-deps
  const reqs = pending?.requests ?? [];
  // A request that went away was confirmed by staff (or expired): refresh the slips.
  const seenKeys = useRef<string[]>([]);
  useEffect(() => {
    const now = reqs.map(keyOf);
    const gone = seenKeys.current.filter(k => !now.includes(k));
    seenKeys.current = now;
    if (gone.length) void home.reload();
  }, [pending]);   // eslint-disable-line react-hooks/exhaustive-deps
  const [dismissed, setDismissed] = useState<string[]>([]);
  const openReq = reqs.find(r => !dismissed.includes(keyOf(r)));
  const openKey = openReq ? keyOf(openReq) : '';
  const closeCode = useCallback(() => setDismissed(d => [...d, openKey]), [openKey]);
  const answered = (p?: Pending) => { asked.current++; if (p) setPending(p); void home.reload(); };
  const tab = ['pickups','orders','services', 'help', 'me'].includes(parts[0]) ? parts[0] : 'home';
  const base = tab === 'home' ? '' : tab;
  const [overlay, arg] = tab === 'home' ? parts : parts.slice(1);
  const closeOverlay = () => back(base);
  useScrollTop(tab);

  return (
    <div className="st-shell">
      <header className="st-top">
        <Brand sub={translate(user.account_type === 'CUSTOMER' ? "Retail" : "Campus")} />
        <IconButton icon="bell" label={translate("Notifications")} badge={data?.unread} onClick={() => go(base ? `${base}/inbox` : 'inbox')} />
      </header>
      {offline && <div className="offline-bar">{isApp ? translate("Can’t reach {value1}.", { value1: serverAddress().replace(/^https?:\/\//, '') }) : translate("You are offline.")}{" "}{translate("Showing your saved slips.")}</div>}
      <main className="st-main">
        {!data ? (home.error ? <div className="stack"><ErrorNote error={home.error} retry={home.reload} /><Button tone="plain" icon="logout" onClick={signOut}>{translate("Sign out")}</Button></div> : <Loading />) :
          tab === 'pickups' && data.home_delivery ? <div className="st-page">
            <a href="#/">‹ {translate('Home')}</a>
            <h1>{translate("Pickups & deliveries")}</h1>
            <HomeDelivery services={data.services??[]} profileAddress={isCustomerHome(data)?data.profile.address:undefined}/>
          </div> :
          tab === 'orders' ? <MyOrders retail={isCustomerHome(data)} /> :
          tab === 'services' ? <Prices services={data.services??[]} workspace={data.workspace_name} hours={data.info.counter_hours}
            retail={isCustomerHome(data)} allowance={!isCustomerHome(data) && planOf(data).hosteler ? data.info.max_kg_per_order : undefined}
            express={data.info.express_enabled ? data.info.express_fee : undefined}
            pickup={!!data.home_delivery} address={isCustomerHome(data)?data.profile.address:undefined}/> :
          tab === 'help' ? <Help home={data} /> :
          tab === 'me' ? <Profile home={data} onSaved={home.reload} onSignOut={signOut} user={user} onUser={onUser} /> :
          <HomePage home={data} paymentScope={paymentScope} pending={pending ?? data.pending} onOpenCodes={() => setDismissed([])} />}
      </main>
      <nav className="st-tabs" aria-label={translate("Main")}>
        <Tab to="" icon="home" label={translate("Home")} on={tab === 'home'} />
        <Tab to="orders" icon="list" label={translate("My orders")} on={tab === 'orders'} />
        <a className="show-id" href={`#/${base ? base+'/' : ''}myqr`} aria-haspopup="dialog">
          <span className="tab-icon"><Icon name="qr" size={24}/></span>{translate("Show QR")}
        </a>
        <Tab to="services" icon="shirt" label={translate("Services")} on={tab==='services'}/>
        <Tab to="me" icon="user" label={translate("Profile")} on={tab === 'me'||tab==='help'} badge={data?.open_complaints}/>
        {/* Computer only: who is signed in, under the menu */}
        {data && (
          <a href="#/me" className="st-side-user">
            <Avatar name={data.profile.name} photo={data.profile.photo} size={40} />
            <span><b>{data.profile.name}</b><small>{isCustomerHome(data) ? data.profile.mobile : data.profile.id_card_no}</small></span>
          </a>
        )}
      </nav>
      {overlay==='invoice' && arg && data && isCustomerHome(data) && <CustomerInvoice key={arg} id={Number(arg)} store={data.workspace_name||'Everjoy Laundry'} name={data.profile.name} close={closeOverlay}/>}
      {overlay === 'slip' && arg && <Slip customer={user.account_type==='CUSTOMER'} id={Number(arg)} cached={data?.open} close={closeOverlay}
        onChat={id=>go(`${base ? base+'/' : ''}chat/${id}`)}/>}
      {overlay==='chat' && arg && <Sheet title="Order messages" onClose={closeOverlay}>
        <OrderChat key={arg} id={Number(arg)}/>
      </Sheet>}
      {overlay === 'inbox' && <Inbox close={() => { closeOverlay(); void home.reload(); }} />}
      {overlay === 'myqr' && data && (isCustomerHome(data) ? <CustomerId close={closeOverlay}/> : <MyQr profile={data.profile} close={closeOverlay}/>)}
      {openReq && <CodePopup key={openKey} r={openReq} onClose={closeCode} onDone={answered} />}
    </div>
  );
}

function Tab({ to, icon, label, on, badge }: { to: string; icon: IconName; label: string; on: boolean; badge?: number }) {
  return (
    <a href={`#/${to}`} className={on ? 'on' : ''} aria-current={on ? 'page' : undefined}>
      <span className="tab-icon"><Icon name={icon} size={22} />{!!badge && <i className="dot-badge">{badge}</i>}</span>
      {translate(label)}
    </a>
  );
}

/* ------------------------------------------------------------------- home */

type CampusPaymentScope = Pick<User, 'id' | 'workspace_id'>;

function HomePage({ home, paymentScope, pending, onOpenCodes }: { home: Home; paymentScope?: CampusPaymentScope; pending?: Pending; onOpenCodes: () => void }) {
  const { open, info } = home;
  const p = home.profile;
  const customer = isCustomerHome(home);
  const hours = info.dropoff_from && info.dropoff_to && info.pickup_from && info.pickup_to ? {
    dropoff: `${t12(info.dropoff_from)}–${t12(info.dropoff_to)}`,
    pickup: `${t12(info.pickup_from)}–${t12(info.pickup_to)}`,
  } : null;
  const active = customer || p.status === 'ACTIVE';
  const ready = open.filter(o => (o.status === 'READY'||o.slips?.some(s=>s.status==='READY')) && !o.delivery_state);
  const readyNotice = ready.some(o=>o.slips?.length)
    ? 'Baskets ready to collect · '+ready.flatMap(o=>o.slips?.filter(s=>s.status==='READY').map(s=>s.tag)??[o.tag_no||o.order_no]).join(', ')
    : ready.length === 1
    ? translate("{value1} is ready. Collect it with your slip.", { value1: ready[0].order_no })
    : translate("{value1} orders are ready to collect.", { value1: ready.length });
  const orders = customer ? open : [...ready, ...open.filter(o => !ready.includes(o))];
  const greeting = (
    <section className="hello">
      <button type="button" className="hello-photo" onClick={() => go('me')} aria-label={translate("Profile")}><Avatar name={p.name} photo={p.photo} size={48} /></button>
      <div className="hello-details">
        <h1>{translate("Hi")}{" "}{firstName(p.name)}</h1>
        {customer ? <p>{home.profile.mobile}</p> : <p>{home.profile.hostel_name}{translate(", room")}{" "}{home.profile.room_no}</p>}
      </div>
      {!customer && active && planOf(home).hosteler && <span className="plan-badge"><Icon name="check" size={14}/>{translate("Hostel plan")}</span>}
    </section>
  );
  return (
    <div className={customer ? "st-home" : "st-home student-home"}>
      {!customer && greeting}
      <div className="home-main">
        {customer && greeting}
        {!customer && home.profile.photo_review==='PENDING' && (home.profile.photo?
          <p className="ready-banner pending"><Icon name="card" size={20}/>Bring your university ID to your next drop-off. Staff will check your profile photo.</p>:
          <button className="ready-banner" onClick={()=>go('me')}>Add a photo in Profile before your first drop-off</button>)}
        {!customer && home.profile.photo_review==='REJECTED' && <section className="stack home-service" role="status">
          <h2>New profile photo required</h2><p>{home.profile.photo_reason}</p>
          <Button icon="camera" onClick={()=>go('me')}>Replace photo</Button>
        </section>}
        {!customer && home.profile.pending_hostel_id && <p className="ready-banner pending"><Icon name="clock" size={18} />{translate("Moving to")}{" "}{home.profile.pending_hostel_name}{translate(", room")}{" "}{home.profile.pending_room_no}{translate(": waiting for the counter to check.")}</p>}
        {!customer && !active ? <AccountState p={home.profile} /> : <>
          {pending?.requests?.map(r => (
            <button key={`${r.order_id}:${r.kind}`} type="button" className="handover-waiting" onClick={onOpenCodes}>
              <Icon name="lock" size={22} />
              <span><b>{translate("The counter is waiting for your code")}</b><small>{r.kind === 'DROPOFF' ? translate("Confirm your drop-off") : translate("Confirm you received")} {r.tag_no ?? r.order_no}</small></span>
              <Icon name="next" size={18} />
            </button>
          ))}
          <p className="sr-only" role="status">{ready.length > 0 && readyNotice}</p>
          <section aria-label={translate("Laundry at the counter")} className="tag-stack">
            {orders.length ? orders.map(o => <OrderTag key={o.id} o={o} />) :
              <a className="counter-empty" href="#/orders">
                <Icon name="shirt" size={22}/><span><small>{translate("Laundry at the counter")}</small>
                <b>{translate("Nothing at the counter")}</b></span>
                <strong>{translate("History")} <Icon name="next" size={14}/></strong>
              </a>}
          </section>
          {!customer && home.due > 0 && <PayDue amount={home.due} info={info} paymentScope={paymentScope} orders={open.filter(o => o.payment_status === 'DUE')} />}
        </>}
      </div>

      <div className="home-side">
        {info.counter_availability && (info.counter_availability.scheduled || info.counter_availability.override || info.counter_availability.paused) &&
          <p className="timings-line"><Icon name="clock" size={16}/><span>
            <b>{info.counter_availability.open?'Counter open':'Counter closed'}</b>
            {info.counter_availability.opensAt && ' · Reopens '+new Date(info.counter_availability.opensAt).toLocaleString(undefined,{
              timeZone:info.counter_availability.timezone,dateStyle:'medium',timeStyle:'short',
            })}
          </span></p>}
        {customer && !home.home_delivery && <p className="timings-line"><Icon name="clock" size={16}/><span>Counter hours · {info.counter_hours}</span></p>}
        {customer && <RetailPayments/>}
        {home.home_delivery && active && <button className="pickup-action" onClick={()=>go('pickups')}>
          <Icon name="truck"/><span><b>{translate("Plan a pickup")}</b><small>{translate("Track pickups and deliveries")}</small></span><Icon name="next"/>
        </button>}
        {customer && <ServiceRating/>}
        {customer ? null : (
          (home.laundry_offices_enabled || hours || active) && <div className="student-home-facts">
            {(home.laundry_offices_enabled || hours) && <section className="student-laundry-office">
              <Icon name={home.laundry_offices_enabled ? "building" : "clock"} size={21} />
              <div>
                <h2>{home.laundry_offices_enabled ? translate("Your drop-off office") : translate("Counter hours")}</h2>
                {home.laundry_offices_enabled && (home.laundry_office ? <><strong>{home.laundry_office.name}</strong><p>{[home.laundry_office.location,home.workspace_name].filter(Boolean).join(' · ')}</p></>
                  : <p>{translate("Your hostel has no assigned laundry office yet. Ask the campus admin.")}</p>)}
                {hours && <dl className="timings-line">
                  <div><dt>{translate("Drop-off")}</dt><dd>{hours.dropoff}</dd></div>
                  <div><dt>{translate("Collection")}</dt><dd>{hours.pickup}</dd></div>
                </dl>}
              </div>
            </section>}
            {active && (planOf(home).hosteler ? <MonthUsage usage={home.usage} info={home.info} />
              : <p className="student-plan-ended"><Icon name="clock" size={18} />{translate("Normal prices")}</p>)}
          </div>
        )}
        {home.announcements.length > 0 && (
          <section className="notices" aria-label={translate("Notices from the laundry")}>
            <h2>{translate("From the laundry")}</h2>
            {home.announcements.map(a => (
              <article key={a.id} className="notice">
                <Icon name="megaphone" size={18} />
                <div><b>{a.title}</b><p>{a.body}</p><small>{ago(a.created_at)}{a.hostel_name ? translate(", for {value1}", { value1: a.hostel_name }) : ''}</small></div>
              </article>
            ))}
          </section>
        )}
      </div>
    </div>
  );
}

function AccountState({ p }: { p: Student }) {
  if (p.status === 'PENDING') return (
    <section className="state-card pending">
      <Icon name="card" size={26} />
      <h2>{translate("One step left: show your ID card")}</h2>
      <p>{p.photo ? '' : translate("Add a clear photo of your face first. ")}{translate("Take your university ID card to the laundry counter. Staff will check your details on the university portal and approve you. It takes a minute.")}</p>
      {!p.photo && <Button icon="camera" onClick={() => go('me')}>{translate("Add my photo")}</Button>}
      <Button tone="primary" icon="qr" onClick={() => go('myqr')}>{translate("Show my ID QR")}</Button>
    </section>
  );
  if (p.status === 'REJECTED') return (
    <section className="state-card rejected">
      <Icon name="alert" size={26} />
      <h2>{translate("Your details need a fix")}</h2>
      <p>{translate("Staff said: “")}{p.review_note}{translate("”. Correct your details and send them again.")}</p>
      <Button tone="primary" icon="edit" onClick={() => go('me')}>{translate("Fix my details")}</Button>
    </section>
  );
  return (
    <section className="state-card rejected">
      <Icon name="lock" size={26} />
      <h2>{translate("Your laundry account is on hold")}</h2>
      <p>{p.review_note ? translate("Reason: {value1}. ", { value1: p.review_note }) : ''}{translate("Please speak to the laundry office.")}</p>
    </section>
  );
}

type Library=Record<string,string[]>;
let library:Promise<Library>|undefined;
function StageArt({status,id}:{status:Order['status'];id:number}){
  const [assets,setAssets]=useState<Library>();
  const [frame,setFrame]=useState(0);
  useEffect(()=>{
    const motion=matchMedia('(prefers-reduced-motion: reduce)');
    let active=true;
    const load=()=>{
      if(motion.matches){setAssets(undefined);return;}
      library??=api<Library>('/me/stages');
      library.then(v=>{if(active && !motion.matches)setAssets(v);}).catch(()=>{library=undefined;});
    };
    load();
    motion.addEventListener('change',load);
    return ()=>{active=false;motion.removeEventListener('change',load);};
  },[]);
  const files=assets?.[status==='DELIVERED'?'collected':status.toLowerCase()];
  useEffect(()=>{
    if(!files || files.length<2)return;
    const timer=setInterval(()=>setFrame(n=>n+1),9000);
    return ()=>clearInterval(timer);
  },[files]);
  if(!files?.length)return null;
  const file=files[(frame+(status==='WASHING'?0:id))%files.length];
  return <img key={file} alt="" loading="lazy" className="stage-art" onError={e=>e.currentTarget.hidden=true} src={apiUrl('/stage-gifs/'+file)}/>;
}

function OrderTag({ o }: { o: Order }) {
  const timeLine = o.status === 'READY' ? `Ready since ${when(o.ready_at, 'short')}` : `Expected ${when(o.expected_at, 'short')}`;
  return (
    <button className={`order-tag s-${o.status.toLowerCase()}`} onClick={() => go(`slip/${o.id}`)}>
      <span className="order-tag-top">
        <span className="tag-title">
          <OrderProgressLabel o={o}/>
          <span className="order-tag-no">{o.order_no}{!o.slips?.length && o.tag_no && <> · {translate("Card")} {o.tag_no}</>}</span>
        </span>
        {o.payment_status==='DUE' ? <span className="tag-due"><b>{rupees(o.amount)}</b><small>{translate('Due')}</small></span> : <PayPill o={o}/>}
      </span>
      <span className="order-tag-meta">{o.service_name ? `${o.service_name.replace(/lawndry/gi, "Laundry")}: ` : ''}{plural(o.clothes_count, 'piece')}{Number(o.weight_kg) > 0 ? `, ${kg(o.weight_kg)}` : ''}{o.service === 'EXPRESS' ? translate(", express") : ''}</span>
      {o.slips?.length?<SlipList o={o}/>:<><Progress status={o.status} /><StageArt status={o.status} id={o.id}/></>}
      <span className="order-tag-foot">
        <span>{timeLine}</span>
        <span className="order-tag-open">{translate("Laundry slip")}{" "}<Icon name="next" size={16} /></span>
      </span>
    </button>
  );
}

function RetailPayments(){
  const windows=useLoad(async()=>{
    const result=await api<{rows:{id:number;amount:number;order_no:string;payment_until:string}[];server_time:number}>('/me/payment-windows');
    return {...result,loaded:Date.now()};
  },[],{every:5000});
  const [,tick]=useState(0);
  useEffect(()=>{
    if(!windows.data?.rows.length)return;
    const ms=Math.min(...windows.data.rows.map(r=>Date.parse(r.payment_until)))-windows.data.server_time;
    const timer=setTimeout(()=>tick(n=>n+1),Math.max(0,ms));
    return ()=>clearTimeout(timer);
  },[windows.data]);
  if(!windows.data || windows.error)return null;
  const now=windows.data.server_time+Date.now()-windows.data.loaded;
  return <>{windows.data.rows.filter(r=>Date.parse(r.payment_until)>now).map(r=>
    <section className="pay-card" key={r.id}>
      <b>{r.order_no} · {rupees(r.amount)}</b>
      <p>Pay with staff present. Available until {when(r.payment_until,'time')}.</p>
      <UpiQr amount={r.amount} order={r.id} note={r.order_no} size={190} showButton/>
      <small>Staff will confirm receipt. If already debited, don’t pay again.</small>
    </section>)}</>;
}

function PayDue({ amount, info, orders, paymentScope }: { amount: number; info: Home['info']; orders: Order[]; paymentScope?: CampusPaymentScope }) {
  const [qr, setQr] = useState(false);
  const note = orders.map(o => o.order_no).join(' ');
  const canUpi = paymentScope && (!!info.upi_id || !!info.has_upi_qr);
  return (
    <section className="pay-card">
      <div>
        <b>{rupees(amount)}{" "}{translate("to pay")}</b>
        <p>{orders.map(o => `${o.order_no}: ${rupees(o.amount)}${o.charge_note ? ` (${o.charge_note})` : o.service_name ? ` (${o.service_name})` : ''}`).join('. ')}.
          {info.pay_before_pickup ? translate(" Pay before you collect.") : ''}</p>
      </div>
      {canUpi && (qr
        ? <UpiQr paymentScope={paymentScope} amount={amount} note={note} size={200} showButton />
        : <Button tone="primary" icon="qr" onClick={() => setQr(true)}>{translate("Pay by UPI")}</Button>)}
      <small>{canUpi ? translate("After paying, show the payment screen at the counter. Staff mark it paid. ") : ''}{translate("Cash is also fine at the counter.")}</small>
    </section>
  );
}

// Artwork supplied for the monthly allowance. Colors come from the tile's theme.
function LaundryBasket() {
  return <svg width="42" height="42" viewBox="0 0 64 64" fill="none" stroke="currentColor" strokeWidth={3}
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M16 27C13 19 21 14 27 18C29 11 40 11 42 18C48 14 54 20 48 27Z" fill="currentColor" fillOpacity=".25" />
    <path d="M12 32L15 52Q15.5 56 19.5 56H44.5Q48.5 56 49 52L52 32Z" fill="currentColor" fillOpacity=".15" />
    <rect x="8" y="26" width="48" height="7" rx="3.5" fill="currentColor" fillOpacity=".3" />
    <path d="M8 28C3.5 28 3.5 32 8 32M56 28C60.5 28 60.5 32 56 32" />
    <circle cx="25" cy="41" r="2.4" fill="currentColor" stroke="none" />
    <circle cx="39" cy="41" r="2.4" fill="currentColor" stroke="none" />
    <path d="M29 45Q32 48 35 45" strokeWidth="2.5" />
    <ellipse cx="20" cy="46" rx="3" ry="2" fill="currentColor" fillOpacity=".35" stroke="none" />
    <ellipse cx="44" cy="46" rx="3" ry="2" fill="currentColor" fillOpacity=".35" stroke="none" />
    <path d="M25 52H39" strokeWidth="2.5" strokeOpacity=".5" />
    <circle cx="52" cy="11" r="3" strokeWidth="2.5" />
    <circle cx="58" cy="19" r="1.6" strokeWidth="2" />
    <circle cx="9" cy="17" r="2.2" strokeWidth="2.5" />
  </svg>;
}

function MonthUsage({ usage, info }: { usage: MonthlyUsage; info: StudentHome['info'] }) {
  // Use the period from the counter's usage totals, including when showing an offline copy.
  const period = new Date(`${usage.month}-01T00:00:00Z`);
  const month = Number.isNaN(period.getTime()) ? translate("This month")
    : new Intl.DateTimeFormat(uiLocale(), { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(period);
  // Show individual baskets for small plans and a summary for large plans.
  const slots = usage.order_limit;
  const uncapped = slots === 0;
  const used = Math.min(slots, usage.orders);
  const summarizeBaskets = slots > 8;
  const shown = uncapped ? Math.min(usage.orders, 3) + 1 : summarizeBaskets ? 1 : slots;
  const shownUsed = uncapped ? shown - 1 : summarizeBaskets ? Number(used === slots) : used;
  const weightSpent = usage.kg_left === 0;
  const remaining = weightSpent ? 0 : slots - used;
  const extraWeightPaid = info.allow_paid_extra !== false && !!info.extra_rate_per_kg;
  return (
    <section className="usage" aria-labelledby="student-usage-month">
      <header className="row-between"><h2 id="student-usage-month">{month}</h2>
        {!uncapped && <span className="plan-badge">{translate("{value1} left",{value1:remaining})}</span>}</header>
      <p className="usage-line"><b>{plural(usage.orders, 'order')}</b>, {kg(usage.kg)}{" "}{translate("washed")}{usage.order_limit ? translate(" (limit {value1} orders)", { value1: usage.order_limit }) : ''}</p>
      <div className="usage-baskets" role="img" aria-label={weightSpent ? translate("Monthly limit of {value1} reached.", {value1:kg(usage.kg_limit)})
        : uncapped ? translate("No monthly order limit") : translate("{value1} of {value2} monthly orders used", {value1:used, value2:slots})}>
        {Array.from({length:shown}, (_,i) => (
          <span key={i} aria-hidden="true" className={i<shownUsed ? 'used' : weightSpent ? 'unavailable' : uncapped ? 'unlimited' : ''}>
            <LaundryBasket/>
          </span>
        ))}
        {uncapped && <small aria-hidden="true">{weightSpent ? translate('Limit reached') : translate('No monthly order limit')}</small>}
        {summarizeBaskets && <small aria-hidden="true">{translate("{value1} of {value2} monthly orders used", {value1:used, value2:slots})}</small>}
      </div>
      {usage.kg_limit > 0 && <p className="usage-note">{usage.kg_left ? translate("{value1} left of your {value2} monthly limit.", { value1: kg(usage.kg_left), value2: kg(usage.kg_limit) }) : translate("Monthly limit of {value1} reached.", { value1: kg(usage.kg_limit) })}
        {!extraWeightPaid && usage.kg_left === 0 ? translate(" New orders open next month.") : ''}</p>}
      <details className="usage-details">
        <summary>{translate("Plan details")}<Icon name="next" size={16}/></summary>
        {!uncapped && !summarizeBaskets && usage.baskets?.map((weight,i) =>
          <p className="usage-note" key={i}>{translate("Order")} {i+1} · {kg(weight)}</p>)}
        {usage.kg_limit > 0 && extraWeightPaid && <p className="usage-note">{translate(" Extra weight costs {value1} per kg.", { value1: rupees(info.extra_rate_per_kg) })}</p>}
        <p className="usage-note">{translate("Each order is free up to")}{" "}{kg(info.max_kg_per_order)}.{extraWeightPaid ? translate(" Over that, you can pay {value1} per extra kg or take some clothes back.", { value1: rupees(info.extra_rate_per_kg) }) : ''}{info.express_enabled ? translate(" Express (faster) service costs {value1}.", { value1: rupees(info.express_fee) }) : ''}</p>
      </details>
    </section>
  );
}

/* ------------------------------------------------------------------ slip */

function Slip({ id, cached, close, customer, onChat }: { customer:boolean; id: number; cached?: Order[]; close: () => void; onChat:(id:number)=>void }) {
  const o = useLoad(async () => { const r = await api<Order & { server_time?: number; items?: InvoiceItem[] }>(`/me/orders/${id}`); noteServerTime(r.server_time); return r; }, [id], { every: 20_000 });
  const order = o.data ?? cached?.find(x => x.id === id);
  const garmentNotes = o.data?.items?.filter(item => item.condition_note || item.care_note);
  const live = order && ['RECEIVED', 'WASHING', 'READY'].includes(order.status);
  useNoScreenshots(!!live);
  return (
    <Sheet title={translate("Laundry slip")} onClose={close} size="sm" className="slip-sheet">
      {!order ? (o.error ? <ErrorNote error={o.error} retry={o.reload} /> : <Loading />) : (
        <>
          {o.data && <Button block onClick={()=>onChat(order.id)}>Order messages</Button>}
          <article className={`slip s-${order.status.toLowerCase()}`}>
            <span className="slip-hole" aria-hidden="true" />
            <header>
              <span className="slip-brand">{translate("Everjoy Laundry")}</span>
              <span className="slip-no">{order.order_no}</span>
              {!order.slips?.length && order.tag_no && <span className="slip-order">{translate("Card")} {order.tag_no}</span>}
              <OrderProgressLabel o={order}/>
            </header>
            {live && order.qr_key ? (
              <div className="slip-qr"><SlipQr orderId={order.id} slipKey={order.qr_key} size={220} /></div>
            ) : live ? (
              <p className="slip-noqr">{translate("The QR could not load. Pull down to refresh, or update the app.")}{" "}{customer ? translate("Give staff your mobile and order number at the counter.") : translate("At the counter you can also give your basket card no. and show your ID card.")}</p>
            ) : (
              <div className={`slip-stamp ${order.status === 'CANCELLED' ? 'void' : ''}`}>{order.status === 'CANCELLED' ? translate("Cancelled") : translate("Collected {value1}", { value1: when(order.delivered_at, 'short') })}</div>
            )}
            {order.slips?.length?<SlipList o={order}/>:order.status!=='CANCELLED' && <div className="slip-stage"><Progress status={order.status}/><StageArt status={order.status} id={id}/></div>}
            <dl className="slip-facts">
              <div><dt>{translate("Clothes")}</dt><dd>{order.clothes_count}{order.returned_count != null && order.returned_count !== order.clothes_count ? translate(" ({value1} returned)", { value1: order.returned_count }) : ''}</dd></div>
              <div><dt>{translate("Weight")}</dt><dd>{kg(order.weight_kg)}</dd></div>
              <div><dt>{translate("Given in")}</dt><dd>{when(order.received_at, 'short')}</dd></div>
              <div><dt>{order.status === 'READY' || order.ready_at ? translate("Ready") : translate("Expected")}</dt><dd>{when(order.ready_at || order.expected_at, 'short')}</dd></div>
              {!customer && <div><dt>{translate("Room")}</dt><dd>{order.room_no}, {order.hostel_name}</dd></div>}
              {order.laundry_office_name && <div className="wide"><dt>{translate("Laundry office")}</dt><dd>{order.laundry_office_name}<small>{order.laundry_office_location}</small></dd></div>}
              <div><dt>{translate("Service")}</dt><dd>{order.service_name?.replace(/lawndry/gi, "Laundry") || translate("Wash & fold")}{order.service === 'EXPRESS' ? translate(", express") : ''}</dd></div>
              {order.amount > 0 && <div className="wide"><dt>{translate("Amount")}</dt><dd>{rupees(order.amount)} <PayPill o={order} />{order.charge_note ? <small>{order.charge_note}</small> : null}</dd></div>}
              {order.note && <div className="wide"><dt>{translate("Note")}</dt><dd>{order.note}</dd></div>}
              {order.cancel_reason && <div className="wide"><dt>{translate("Reason")}</dt><dd>{order.cancel_reason}</dd></div>}
            </dl>
            {!!garmentNotes?.length && <section className="slip-garment-notes">
              <h2>{translate("Garment notes")}</h2>
              {garmentNotes.map(item => <div key={item.line_no}>
                <b>{item.service_name}{item.garment && ` · ${item.garment}`}</b>
                <GarmentNotes item={item} />
              </div>)}
            </section>}
            <SlipConfirmations order={order} />
            {order.events && (
              <ol className="slip-timeline">
                {order.events.map((e, i) => <li key={i}><b>{eventLabel(e.type, customer ? 'customer' : 'student')}</b><span>{when(e.at, 'short')}{e.by_name && e.by_role !== 'STUDENT' ? translate(", by {value1}", { value1: e.by_name }) : ''}</span></li>)}
              </ol>
            )}
          </article>
          {live && order.delivery_state ? <p className="slip-help">{translate("Show your QR when your laundry arrives. Confirm only after checking your items.")}</p> : live && <p className="slip-help">{translate("Show this QR at the counter when you collect")}{order.tag_no ? translate(", or tell them {value1}{value2}", { value1: order.basket_cards ? 'the basket cards ' + order.basket_cards : 'card ' + order.tag_no, value2: customer?'':' and show your ID card' }) : ''}{translate(". The QR changes every 30 seconds, so a screenshot or a photo of it won't work.")}</p>}
          <Button icon="help" block onClick={() => go(`help/new/${order.id}`)}>{translate("Report a problem with this order")}</Button>
        </>
      )}
    </Sheet>
  );
}

/* ---------------------------------------------------- two-sided register */

/**
 * The pop-up when the counter takes your laundry or hands it back: what you confirm, and a code that
 * changes every 30 seconds. Read it out to the staff member; they type it in. That's your signature.
 */
function CodePopup({ r, onClose, onDone }: { r: Pending['requests'][number]; onClose: () => void; onDone: (p?: Pending) => void }) {
  const { code, left, failed } = useRotatingCode(r.key, r.order_id, r.kind, r.step_seconds);
  useNoScreenshots();   // the code is only for the person at the counter
  const [wrong, setWrong] = useState(false);
  const [reason, setReason] = useState('');
  const { busy, error, submit } = useFormAction();
  const dispute = async () => {
    const res = await submit(() => api<{ pending: Pending }>(`/me/orders/${r.order_id}/dispute`, { body: { kind: r.kind, reason } }), translate("Told the counter. A complaint was opened for you."));
    if (res) onDone(res.pending);
  };
  return (
    <Sheet title={r.kind === 'DROPOFF' ? translate("Confirm your drop-off") : translate("Confirm your collection")} onClose={onClose} size="sm" className="code-popup">
      <div className="stack">
        <p className="handover-ask-head"><span className="card-no">{r.order_no}</span><span>{r.staff_name}{" "}{translate("at the counter is waiting for your code.")}</span></p>
        {r.tag_no && <p className="confirm-baskets"><b>{translate(r.handover_scope === 'WHOLE' ? 'Whole order' : r.handover_scope === 'REMAINING' ? 'All remaining baskets' : r.handover_scope === 'SELECTED' ? 'Selected baskets' : 'Basket cards')}</b> {r.tag_no}</p>}
        <p className="confirm-sentence">“{r.statement}”</p>
        {r.amount > 0 && <p className="handover-ask-pay"><Icon name="rupee" size={18} />{translate("You pay")}{" "}{rupees(r.amount)}{" "}{translate("at the counter")}{r.pay_method ? ` (${r.pay_method === 'UPI' ? 'UPI' : 'cash'})` : ''}.</p>}
        {wrong ? (
          <>
            <Field label={translate("What is wrong?")} hint={translate("The counter sees this straight away, and the office gets a complaint.")}>
              <textarea value={reason} onChange={e => setReason(e.target.value)} rows={3} maxLength={300} placeholder={r.kind === 'DROPOFF' ? translate("e.g. I gave 9 clothes, not 8") : translate("e.g. One shirt is missing")} autoFocus />
            </Field>
            {error && <ErrorNote error={error} />}
            <div className="btn-pair">
              <Button tone="plain" onClick={() => setWrong(false)}>{translate("Back")}</Button>
              <Button tone="danger" busy={busy} disabled={reason.trim().length < 3} onClick={dispute}>{translate("Tell the counter")}</Button>
            </div>
          </>
        ) : (
          <>
            <div className="code-show" aria-live="polite">
              <span className="code-show-label">{translate("If this is right, read this code to the staff:")}</span>
              {failed ? <b className="code-digits">—</b> : <b className="code-digits">{code ? `${code.slice(0, 3)} ${code.slice(3)}` : '··· ···'}</b>}
              <span className="code-timer"><i style={{ width: `${(left / r.step_seconds) * 100}%` }} />{translate("New code in")}{" "}{left}{" "}{translate("s")}</span>
            </div>
            {failed && <ErrorNote error={translate("This screen can't make the code (it needs a secure https page). Ask the staff to help.")} />}
            <button type="button" className="link-btn confirm-wrong" onClick={() => setWrong(true)}>{translate("Something is wrong")}</button>
            <small className="muted">{r.kind === 'PICKUP' ? translate("Check your clothes before you give the code. ") : ''}{translate("Never give this code to anyone who is not at the laundry counter.")}</small>
          </>
        )}
      </div>
    </Sheet>
  );
}

/** On the slip: what the student confirmed, like their signature in the old register. */
function SlipConfirmations({ order }: { order: Order }) {
  const live = ['RECEIVED', 'WASHING', 'READY'].includes(order.status);
  const sig = (kind: 'DROPOFF' | 'PICKUP') => order.signoffs?.find(s => s.kind === kind && !s.superseded_at);
  const line = (kind: 'DROPOFF' | 'PICKUP', ack?: string | null, at?: string | null) => {
    const s = sig(kind);
    const ok = isConfirmed(ack);
    const label = kind === 'DROPOFF' ? 'Drop-off' : 'Collection';
    return (
      <div className={`slip-confirm ${ok ? 'ok' : ack === 'DISPUTED' ? 'bad' : ack === 'OVERRIDE' ? 'warn' : 'wait'}`}>
        <Icon name={ok ? 'check' : ack ? 'alert' : 'clock'} size={16} />
        <span>
          <b>{label}: </b>
          {ok ? `${ack === 'CODE' ? 'you confirmed with your code' : ack === 'COUNTER' ? 'confirmed at the counter' : ack === 'SIGNATURE' ? 'you signed at the counter' : 'you confirmed in the app'}, ${when(at, 'short')}`
            : ack === 'DISPUTED' ? translate("you reported a problem{value1}", { value1: s?.reason ? `: “${s.reason}”` : '' })
            : ack === 'OVERRIDE' ? `${kind === 'DROPOFF' ? 'counted as received by the admin without your code' : 'handed over by the admin without your confirmation'}${s?.reason ? ` (${s.reason})` : ''}`
            : live && kind === 'DROPOFF' ? translate("not confirmed yet, so it is not counted as received. Give the code from your phone at the counter.") : ackLabel(ack, kind)}
        </span>
        {s?.signature && <SignatureImage name={s.signature} />}
      </div>
    );
  };
  if (order.status === 'CANCELLED') return null;
  return (
    <div className="slip-confirms">
      {line('DROPOFF', order.dropoff_ack, order.dropoff_ack_at)}
      {(order.status === 'DELIVERED' || order.pickup_ack) && line('PICKUP', order.pickup_ack, order.pickup_ack_at)}
    </div>
  );
}



function Help({ home }: { home: Home }) {
  const customer = isCustomerHome(home);
  const [, sub, orderId] = useRoute();
  const list = useLoad(() => api<{ rows: Complaint[]; categories: string[] }>('/me/complaints'), []);
  return (
    <div className="st-page">
      <a href="#/me">← {translate("Profile")}</a>
      <h1>{translate("Help")}</h1>
      <Button tone="primary" icon="plus" block onClick={() => go('help/new')} disabled={home.profile.status !== 'ACTIVE'}>{translate("Report a problem")}</Button>
      {!customer && <a className="guide-link" href="guide/students.html"><Icon name="help" size={20} /><span><b>{translate("How to use Everjoy")}</b><small>{translate("Step-by-step guide with pictures")}</small></span><Icon name="next" size={18} /></a>}
      <h2 className="sub">{translate("My complaints")}</h2>
      {!list.data ? (list.error ? <ErrorNote error={list.error} retry={list.reload} /> : <Loading />) : !list.data.rows.length
        ? <p className="muted">{translate("No complaints. If clothes go missing or come back damaged, report it here with the order number.")}</p>
        : <div className="complaints">{list.data.rows.map(c => <ComplaintCard key={c.id} c={c} />)}</div>}
      <h2 className="sub">{translate("Good to know")}</h2>
      <dl className="faq">
        {!customer && <><dt>{translate("How much can I give at once?")}</dt><dd>{kg(home.info.max_kg_per_order)}{" "}{translate("per order is free with the hostel plan.")}{home.info.allow_paid_extra !== false && home.info.extra_rate_per_kg ? translate(" If your clothes weigh more, you can pay {value1} per extra kg or take some back.", { value1: rupees(home.info.extra_rate_per_kg) }) : translate(" Heavier loads need a second order.")}{" "}{translate("Staff weigh and count your clothes, and the slip appears on your phone.")}</dd></>}
        <dt>{translate("Can I pay by UPI?")}</dt><dd>{customer ? "Staff can open UPI on Home at booking or pickup. Ask them to confirm receipt." : home.info.upi_id || home.info.has_upi_qr ? translate("Yes. Tap “Pay by UPI” on Home to see the QR, pay, and show the payment screen at the counter. Cash also works.") : translate("Pay in cash at the counter.")}</dd>
        <dt>{translate("My phone is dead at pickup")}</dt><dd>{customer ? translate("Give staff the mobile number on your account and your order number.") : translate("Tell staff your order number and show your ID card. They can find the order without the QR.")}</dd>
        <dt>{translate("I forgot my password")}</dt><dd>{translate("Tap “Forgot your password?” on the sign-in page to get a code at your registered email address.")}</dd>
        <dt>{translate("Counter timings")}</dt><dd>{home.info.dropoff_from ? <>{translate("Give laundry:")}{" "}{t12(home.info.dropoff_from)}–{t12(home.info.dropoff_to!)}{translate(". Collect:")}{" "}{t12(home.info.pickup_from!)}–{t12(home.info.pickup_to!)}. </> : null}{home.info.counter_hours}</dd>
      </dl>
      {sub === 'new' && list.data && <NewComplaint categories={list.data.categories} orderId={orderId} close={() => back('help')} onDone={() => { void list.reload(); back('help'); }} />}
    </div>
  );
}

function ComplaintCard({ c }: { c: Complaint }) {
  return (
    <article className={`complaint c-${c.status.toLowerCase()}`}>
      <header><b>{translate(c.category)}</b><span className={`pill cs-${c.status.toLowerCase()}`}>{c.status === 'IN_PROGRESS' ? translate("Being checked") : c.status === 'OPEN' ? translate("Sent") : translate("Resolved")}</span></header>
      <p>{c.description}</p>
      <small>{c.order_no ? `${c.order_no}, ` : ''}{ago(c.created_at)}</small>
      {c.photo && <Photo name={c.photo} alt="Photo you attached" />}
      {c.updates?.filter(u => u.message).map((u, i) => (
        <blockquote key={i} className={u.by_role === 'STUDENT' ? 'mine' : ''}><p>{u.message}</p><cite>{u.by_role === 'STUDENT' ? translate("You") : u.by_name}, {ago(u.at)}</cite></blockquote>
      ))}
    </article>
  );
}

function NewComplaint({ categories, orderId, close, onDone }: { categories: string[]; orderId?: string; close: () => void; onDone: () => void }) {
  const orders = useLoad(() => api<{ rows: Order[] }>('/me/orders?limit=20'), []);
  const [f, setF] = useState({ orderId: orderId ?? '', category: '', description: '' });
  const [photo, setPhoto] = useState<File | null>(null);
  const { busy, error, submit } = useFormAction();
  const send = async (e: FormEvent) => {
    e.preventDefault();
    const form = new FormData();
    Object.entries(f).forEach(([k, v]) => form.append(k, v));
    if (photo) { const small = await shrinkPhoto(photo); form.append('photo', small, small === photo ? photo.name : 'photo.jpg'); }
    if (await submit(() => api('/me/complaints', { form }), translate("Complaint sent. You will get a reply here."))) onDone();
  };
  return (
    <Sheet title={translate("Report a problem")} onClose={close}>
      <form className="stack" onSubmit={send}>
        <Field label={translate("Which order?")}>
          <select value={f.orderId} onChange={e => setF({ ...f, orderId: e.target.value })}>
            <option value="">{translate("Not about one order")}</option>
            {orders.data?.rows.map(o => <option key={o.id} value={o.id}>{o.order_no}, {when(o.received_at, 'date')}, {o.clothes_count}{" "}{translate("clothes")}</option>)}
          </select>
        </Field>
        <Field label={translate("What went wrong?")}>
          <select value={f.category} onChange={e => setF({ ...f, category: e.target.value })} required>
            <option value="">{translate("Choose")}</option>
            {categories.map(c => <option key={c} value={c}>{translate(c)}</option>)}
          </select>
        </Field>
        <Field label={translate("Tell us more")} hint={translate("Colour, brand or name label help staff find missing items")}>
          <textarea rows={4} value={f.description} onChange={e => setF({ ...f, description: e.target.value })} required />
        </Field>
        <Field label={translate("Photo (optional)")}>
          <input type="file" accept="image/*" capture="environment" onChange={e => setPhoto(e.target.files?.[0] ?? null)} />
        </Field>
        {error && <ErrorNote error={error} />}
        <Button tone="primary" block busy={busy} disabled={!f.category || f.description.trim().length < 5}>{translate("Send complaint")}</Button>
      </form>
    </Sheet>
  );
}

/* --------------------------------------------------------------- profile */

function Profile({ home, onSaved, onSignOut, user, onUser }: { home: Home; onSaved: () => void; onSignOut: () => void; user: User; onUser: (u: User) => void }) {
  const [, sub] = useRoute();
  if (isCustomerHome(home)) return <CustomerAccount delivery={!!home.home_delivery} profile={home.profile} onSignOut={onSignOut} user={user} onUser={onUser} onSaved={onSaved} sub={sub}/>;
  const p = home.profile;
  const status: Record<string, string> = { ACTIVE: 'Approved', PENDING: 'Waiting for approval', REJECTED: 'Needs a fix', SUSPENDED: 'On hold' };
  return (
    <div className="st-page">
      <div className="profile-heading"><h1>{translate("Profile")}</h1><LanguagePicker /><ThemePicker/></div>
      <ProfilePhoto p={p} onSaved={onSaved} />
      {home.home_delivery && <HomeDelivery addressesOnly services={[]}/>}
      <dl className="profile-card">
        <div><dt>{translate("Name")}</dt><dd>{p.name}</dd></div>
        <div><dt>{translate("ID card no.")}</dt><dd>{p.id_card_no}</dd></div>
        <div><dt>{translate("Mobile")}</dt><dd>{p.mobile}</dd></div>
        <div><dt>{translate("University email")}</dt><dd>{p.email ?? <AddEmail onSaved={onSaved} />}</dd></div>
        <div><dt>{translate("Hostel and room")}</dt><dd>{p.hostel_name}{translate(", room")}{" "}{p.room_no}{p.pending_hostel_id ? <small>{translate("Change to")}{" "}{p.pending_hostel_name}{translate(", room")}{" "}{p.pending_room_no}{" "}{translate("is waiting for the counter")}</small> : null}</dd></div>
        {p.status === 'ACTIVE' && <div><dt>{translate("Hostel plan")}</dt><dd>{translate(planOf(home).label)}</dd></div>}
        <div><dt>{translate("Account")}</dt><dd><span className={`pill acc-${p.status.toLowerCase()}`}>{translate(status[p.status])}</span></dd></div>
      </dl>
      <div className="menu-list">
        <button onClick={()=>go('help')}><Icon name="help"/><span>{translate("Help")}</span><Icon name="next" size={18}/></button>
        <button onClick={() => go('me/edit')}><Icon name="edit" /><span>{translate("Change room, hostel or mobile")}</span><Icon name="next" size={18} /></button>
        <button onClick={() => go('me/myqr')}><Icon name="qr" /><span>{translate("My ID QR for the counter")}</span><Icon name="next" size={18} /></button>
        <button onClick={() => go('me/password')}><Icon name="lock" /><span>{translate("Change password")}</span><Icon name="next" size={18} /></button>
        <button onClick={onSignOut} className="danger"><Icon name="logout" /><span>{translate("Sign out")}</span></button>
      </div>
      {sub === 'edit' && <EditProfile p={p} close={() => back('me')} onSaved={() => { onSaved(); back('me'); }} />}
      {sub === 'password' && <Sheet title={translate("Change password")} onClose={() => back('me')} size="sm"><ChangePassword user={user} onDone={u => { onUser(u); back('me'); }} /></Sheet>}
    </div>
  );
}

function CustomerAccount({ delivery, profile, user, onUser, onSaved, onSignOut, sub }: {
  delivery:boolean;profile:CustomerProfile; user:User; onUser:(u:User)=>void; onSaved:()=>void; onSignOut:()=>void; sub?:string;
}) {
  return <div className="st-page">
    <div className="profile-heading"><h1>{translate("Profile")}</h1><LanguagePicker /><ThemePicker/></div>
    <ProfilePhoto p={profile} onSaved={onSaved}/>
    {delivery && <HomeDelivery addressesOnly services={[]} profileAddress={profile.address}/>}
    <dl className="profile-card">
      <div><dt>{translate("Name")}</dt><dd>{profile.name}</dd></div>
      <div><dt>{translate("Mobile")}</dt><dd>{profile.mobile}</dd></div>
      <div><dt>{translate("Email")}</dt><dd>{profile.email}{profile.email_verified_at && <small>{translate("Verified")}</small>}</dd></div>
      <div><dt>{translate("Address")}</dt><dd>{profile.address}</dd></div>
    </dl>
    <div className="menu-list">
        <button onClick={()=>go('help')}><Icon name="help"/><span>{translate("Help")}</span><Icon name="next" size={18}/></button>
      <button onClick={()=>go('me/edit')}><Icon name="edit"/><span>{translate("Edit name and address")}</span><Icon name="next" size={18}/></button>
      <button onClick={()=>go('me/password')}><Icon name="lock"/><span>{translate("Change password")}</span><Icon name="next" size={18}/></button>
      <button className="danger" onClick={onSignOut}><Icon name="logout"/><span>{translate("Sign out")}</span></button>
    </div>
    {sub==='edit' && <CustomerProfileForm profile={profile} close={()=>back('me')} onSaved={()=>{onSaved();back('me');}}/>}
    {sub==='password' && <Sheet title={translate("Change password")} onClose={()=>back('me')} size="sm"><ChangePassword user={user} onDone={u=>{onUser(u);back('me');}}/></Sheet>}
  </div>;
}

function CustomerProfileForm({profile,close,onSaved}: {profile:CustomerProfile;close:()=>void;onSaved:()=>void}) {
  const [name,setName] = useState(profile.name);
  const [address,setAddress] = useState(profile.address);
  const {busy,error,submit} = useFormAction();
  async function save(e:FormEvent) {
    e.preventDefault();
    const result=await submit(()=>api('/me/profile',{method:'PATCH',body:{name,address}}),translate("Profile saved"));
    if (result !== undefined) onSaved();
  }
  return <Sheet title={translate("Edit profile")} onClose={close} size="sm"><form className="stack" onSubmit={save}>
    <Field label={translate("Full name")}><input autoComplete="name" required minLength={2} maxLength={80} value={name} onChange={e=>setName(e.target.value)}/></Field>
    <Field label={translate("Address")}><textarea autoComplete="street-address" required minLength={3} maxLength={300} value={address} onChange={e=>setAddress(e.target.value)}/></Field>
    {error && <ErrorNote error={error}/>}<Button tone="primary" busy={busy}>{translate("Save changes")}</Button>
  </form></Sheet>;
}

function EditProfile({ p, close, onSaved }: { p: Student; close: () => void; onSaved: () => void }) {
  const info = useLoad(() => api<{ hostels: Hostel[] }>('/public/info'), []);
  const identity = p.status === 'PENDING' || p.status === 'REJECTED';
  const [f, setF] = useState({ name: p.name, idCardNo: p.id_card_no, mobile: p.mobile, hostelId: String(p.pending_hostel_id ?? p.hostel_id), roomNo: p.pending_room_no ?? p.room_no });
  const { busy, error, submit } = useFormAction();
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const body = identity ? f : { mobile: f.mobile, hostelId: f.hostelId, roomNo: f.roomNo };
    const moved = !identity && (f.hostelId !== String(p.hostel_id) || f.roomNo.trim().toUpperCase() !== p.room_no);
    if (await submit(() => api('/me/profile', { method: 'PATCH', body }), p.status === 'REJECTED' ? translate("Sent again for approval") : moved ? translate("Saved. The counter will check your new room before it changes.") : translate("Profile saved"))) onSaved();
  };
  return (
    <Sheet title={p.status === 'REJECTED' ? translate("Fix and resubmit") : translate("Edit details")} onClose={close}>
      <form className="stack" onSubmit={save}>
        {identity ? <>
          <Field label={translate("Full name")}><input value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></Field>
          <Field label={translate("ID card no.")}><input value={f.idCardNo} onChange={e => setF({ ...f, idCardNo: e.target.value })} autoCapitalize="characters" /></Field>
        </> : <p className="muted small">{translate("Name and ID card no. are locked after approval. A new hostel or room changes only after the counter checks it.")}</p>}
        <Field label={translate("Mobile number")}><input value={f.mobile} onChange={e => setF({ ...f, mobile: e.target.value })} inputMode="tel" /></Field>
        <div className="field-row">
          <Field label={translate("Hostel")}>
            <select value={f.hostelId} onChange={e => setF({ ...f, hostelId: e.target.value })}>
              {(info.data?.hostels ?? [{ id: p.hostel_id, name: p.hostel_name }]).map(h => <option key={h.id} value={h.id}>{h.name}</option>)}
            </select>
          </Field>
          <Field label={translate("Room no.")}><input value={f.roomNo} onChange={e => setF({ ...f, roomNo: e.target.value })} autoCapitalize="characters" /></Field>
        </div>
        {error && <ErrorNote error={error} />}
        <Button tone="primary" block busy={busy}>{p.status === 'REJECTED' ? translate("Send for approval") : translate("Save")}</Button>
      </form>
    </Sheet>
  );
}

function MyQr({ profile, close }: { profile: Student; close: () => void }) {
  useNoScreenshots();
  return (
    <Sheet title={translate("My ID for the counter")} onClose={close} size="sm">
      <div className="my-qr">
        <QrImage text={translate("EJS:{value1}", { value1: profile.id_card_no })} size={220} />
        <b>{profile.name}</b>
        <span>{profile.id_card_no}</span>
        <p className="muted small">{translate("Staff scan this to open your account. Keep your physical ID card ready too.")}</p>
      </div>
    </Sheet>
  );
}

function Inbox({ close }: { close: () => void }) {
  const list = useLoad(() => api<{ rows: Notice[]; unread: number }>('/notifications'), []);
  useEffect(() => { if (list.data?.unread) void api('/notifications/read', { method: 'POST' }).catch(() => {}); }, [list.data?.unread]);
  return (
    <Sheet title={translate("Notifications")} onClose={close}>
      <PhoneNotificationSetting />
      {!list.data ? <Loading /> : !list.data.rows.length ? <Empty icon="bell" title={translate("No notifications yet")}>{translate("Updates about your laundry will appear here.")}</Empty> : (
        <ul className="inbox">
          {list.data.rows.map(n => (
            <li key={n.id} className={n.read_at ? '' : 'unread'}>
              <button onClick={() => n.order_id && go(`${n.title==='Order message'?'chat':'slip'}/${n.order_id}`)} disabled={!n.order_id}>
                <b>{n.title}</b><p>{n.body}</p><small>{ago(n.created_at)}</small>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}

/** Profile photo: the student adds it until approval; afterwards it is locked and only the counter changes it. */
function ProfilePhoto({ p, onSaved }: { p: Student | CustomerProfile; onSaved: () => void }) {
  const { busy, run } = useAction();
  const customer = 'account_type' in p && p.account_type === 'CUSTOMER';
  const review='photo_review' in p ? p.photo_review : null;
  const locked = !customer && p.status === 'ACTIVE' && !!p.photo && review!=='REJECTED';
  const pick = async (file: File | undefined) => {
    if (!file) return;
    const small = await shrinkPhoto(file, 900);
    const form = new FormData();
    form.append('photo', small, 'photo.jpg');
    if (await run(() => api('/me/photo', { form }), translate("Photo saved")) !== undefined) onSaved();
  };
  return (
    <div className="photo-row profile-photo">
      <Avatar name={p.name} photo={p.photo} size={64} />
      <div className="stack">
        {review==='REJECTED' && 'photo_reason' in p && <p role="alert"><b>Photo rejected</b> · {p.photo_reason}</p>}
        {locked ? <p className="muted small">{review==='PENDING'?'Photo submitted. Show your university ID at the counter for verification.':translate("Your photo is checked by the counter. To change it, ask at the counter.")}</p> : <>
          <p className="muted small">{customer ? translate("Profile photo (optional)") : review==='REJECTED' ? "Upload a new, clear face photo and ask staff to review it." : p.photo ? translate("Staff compare this with your face at the counter.") : translate("Add a clear photo of your face. Staff compare it with you at the counter.")}</p>
          <PhotoSource compact disabled={busy} onPhoto={file => { void pick(file); }} />
        </>}
      </div>
    </div>
  );
}

/** Students registered before email codes add their university email once. */
function AddEmail({ onSaved }: { onSaved: () => void }) {
  const [email, setEmail] = useState('');
  const [open, setOpen] = useState(false);
  const [otp, setOtp] = useState<OtpStart | null>(null);
  const { busy, error, submit } = useFormAction();
  if (!open) return <button type="button" className="link-btn" onClick={() => setOpen(true)}>{translate("Add your university email")}</button>;
  // The email is saved only after the code sent to it is typed in.
  if (otp) return <Sheet title={translate("Confirm your email")} onClose={() => setOtp(null)} size="sm"><OtpStep start={otp} onDone={() => { toast(translate("Email added")); setOtp(null); onSaved(); }} onBack={() => setOtp(null)} /></Sheet>;
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const r = await submit(() => api<OtpStart>('/me/email', { method: 'PUT', body: { email } }));
    if (r) setOtp(r);
  };
  return (
    <form className="stack" onSubmit={save}>
      <input type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder={translate("name@university.edu")} inputMode="email" autoCapitalize="none" aria-label={translate("University email")} />
      {error && <ErrorNote error={error} />}
      <Button size="sm" tone="primary" busy={busy} disabled={!email.includes('@')}>{translate("Save email")}</Button>
    </form>
  );
}

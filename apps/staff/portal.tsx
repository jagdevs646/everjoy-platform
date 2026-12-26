import { useDashboard, OrderDashboard, dashboardLanes, type DashboardLane } from './order-dashboard';
import {FirstDropoff} from './photo-review';
import { EmployeeProvider, useEmployee } from '../../packages/web/employee';
import { roleLabels, type EmployeeRole } from '../../packages/shared/access';
import {apply as applyAppearance} from '../../packages/web/appearance';
import {ThemePicker} from '../../packages/web/theme-picker';
import {IconButton} from '../../packages/web/ui';
import { DeliveryQueue } from '../../packages/web/delivery-queue';
import type { Booking } from '../../packages/web/delivery';
import { translate, uiLocale } from '../../packages/web/i18n';
import { LanguagePicker } from '../../packages/web/language-picker';
import { CounterShiftClose } from '../../packages/web/shift-close';
import { Exceptions } from '../../packages/web/office-workflows';
import { OfficeStudentForm, type ClaimCode } from '../../packages/web/add-student';
import { InvoiceItems, InvoiceSummary, blankLine, type InvoiceLine, type InvoiceQuote } from '../../packages/web/invoice';
import { GarmentMatch } from '../../packages/web/garment-tags';
import { FormEvent, KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Announcement, Hostel, LaundryOffice, api, ApiError, Order, Service, Student, User } from '../../packages/web/api';
import { selectedWorkspace, selectWorkspace } from '../../packages/web/platform';
import { type Customer, CustomersList, RetailCounter } from '../../packages/web/retail-counter';
import { ChangePassword } from '../../packages/web/change-password';
import { go, kg, plural, requestId, rupees, toast, useAction, useFormAction, useLoad, useRoute, useScrollTop, when } from '../../packages/web/lib';
import { ComplaintsBoard, ComplaintSheet, CounterStudent, DefaultBasketCard, HandOver, OpsSettings, OrderSheet, serviceLine, StudentFacts, StudentLine, StudentSheet } from '../../packages/web/ops';
import { CodeEntry, useSignRules } from '../../packages/web/signoff';
import { Avatar, Brand, Button, Empty, ErrorNote, Field, Icon, IconName, Loading, PayPill, Scanner, Segmented, Sheet, isAwaiting, StatusPill, Stepper } from '../../packages/web/ui';

type Summary = {
  today: { received: number; kg: number; clothes: number; delivered: number; collected: number };
  open: { received: number; washing: number; ready: number; late: number; unconfirmed?: number };
  office_session:string; preferred_office?:number; laundry_offices?: LaundryOffice[];
  pending_students: number; room_changes: number; services: Service[]; open_complaints: number; dues: number; settings: OpsSettings; announcements: Announcement[];
};

export function StaffApp({ user, onSignOut, onUser, onAdmin }: { user: User; onSignOut: () => void; onUser: (u: User) => void; onAdmin?: () => void }) {
  // Keep the counter palette and its dark default confined to signed-in staff.
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-staff-workspace', '');
    applyAppearance();
    return () => {
      root.removeAttribute('data-staff-workspace');
      applyAppearance();
    };
  }, []);
  const [location, setLocation] = useState(selectedWorkspace);
  const places = useLoad(() => api<{rows: {id:number; name:string; kind:'RETAIL'|'CAMPUS'; pending:number; can_enrol_students?:boolean}[]}>('/access/workspaces'), [], {every:15_000});
  const rows = places.data?.rows;
  const current = rows?.find(w => String(w.id) === location);
  const dashboardAccess = user.employee?.role_name!=='DELIVERY_STAFF' &&
    (user.employee?.role_name==='SUPER_ADMIN' || !!user.employee?.permissions.includes('orders'));
  const choose = (id:number, path='') => {
    const next=String(id);
    selectWorkspace(next);
    setLocation(next);
    go(path);
  };
  useEffect(() => {
    if (!rows || current) return;
    if (rows.length===1 || dashboardAccess && rows.length>0) {
      selectWorkspace(String(rows[0].id));
      setLocation(String(rows[0].id));
    }
    else if (location) { selectWorkspace(''); setLocation(''); }
  }, [rows,current,location,dashboardAccess]);
  if (!rows) return places.error ? <ErrorNote error={places.error} retry={places.reload}/> : <Loading/>;
  if (!current && rows.length && dashboardAccess) return <Loading/>;
  if (!current) return <main className="sf-page workspace-chooser">
    <Brand sub={translate("Counter")}/><h1>{rows.length?translate("Where are you working?"):translate("No access yet")}</h1>
    {!rows.length && <p>{translate("Ask the admin to assign you a workspace.")}</p>}
    {rows.map(w=><Button key={w.id} block onClick={()=>choose(w.id,'counter')}>{w.name}{w.pending>0 && ' · '+w.pending+' pending'}</Button>)}
    <Button onClick={onSignOut}>{translate("Sign out")}</Button>
  </main>;
  return <EmployeeProvider value={user.employee}><CounterWorkspace key={current.id} {...{user,onSignOut,onUser,onAdmin}} retail={current.kind==='RETAIL'} canEnrol={user.role==='ADMIN' || !!current.can_enrol_students} onQueue={(workspace,lane,office)=>choose(workspace,
      'orders/'+lane+(office===undefined?'':'/'+office))} locationPicker={
    <label className="counter-location"><span className="sr-only">{translate("Working at")}</span>{rows.length===1 ? <b>{current.name}</b> : <select value={current.id} onChange={e=>choose(Number(e.target.value))}>
        {rows.map(w=><option value={w.id} key={w.id}>{w.name}{w.pending>0?' · '+w.pending+' pending':''}</option>)}
      </select>}
    </label>
  }/></EmployeeProvider>;
}

type CounterTask={key:string;title:string;detail:string;order?:number;customer?:Customer;student?:number};
const queueOrder=(o:Pick<Order,'id'|'order_no'|'student_name'|'basket_cards'|'tag_no'>):CounterTask=>({
  key:'order-'+o.id,title:o.student_name||o.order_no,detail:[o.order_no,o.basket_cards||o.tag_no].filter(Boolean).join(' · '),order:o.id
});
function CounterWorkspace({ user, onSignOut, onUser, onAdmin, locationPicker, retail, canEnrol, onQueue }: {
  user: User; onSignOut: () => void; onUser: (u: User) => void; onAdmin?: () => void; locationPicker: React.ReactNode; retail:boolean; canEnrol:boolean; onQueue:(workspace:number,lane:DashboardLane,office?:number)=>void;
}) {
  const parts = useRoute();
  const { employee, driver, can } = useEmployee();
  const title = employee ? (employee.custom_role_name ?? roleLabels[employee.role_name as EmployeeRole]) : translate('Staff');
  const canBook = can('delivery');
  const canReceive = !driver && can('create','orders','people');
  const canHandOver = !driver && can('orders','edit','billing');
  const canScan = !driver && can('orders') && employee?.role_name!=='LAUNDRY_STAFF';
  const canProcess = !driver && can('orders');
  const canSupport = !driver && can('people');
  const canChat = canProcess && canSupport && employee?.role_name!=='LAUNDRY_STAFF';
  const trips=useLoad(()=>canBook ? api<{pending:number;latest:number;enabled:boolean}>('/ops/delivery/summary') :
    Promise.resolve({pending:0,latest:0,enabled:false}),[canBook],{every:10000});
  const pages = [
    canProcess && 'dashboard',
    canReceive && 'counter',
    canBook && (driver || trips.data?.enabled) && 'bookings',
    canScan && 'scan',
    canProcess && 'orders',
    canSupport && 'students',
    canSupport && 'issues',
  ].filter(Boolean);
  const request = parts[0]==='pickup' ? 'scan' : parts[0] || (canProcess ? 'dashboard' : 'counter');
  const page = pages.includes(request) ? request : pages[0];
  const seen=useRef<number|null>(null);
  const [notice,setNotice]=useState(false);
  useEffect(()=>{
    const q=trips.data;
    if(!q) return;
    if(!q.pending) setNotice(false);
    else if(q.latest>(seen.current??0) && (seen.current!==null||page!=='bookings')) setNotice(true);
    seen.current=Math.max(seen.current??0,q.latest);
  },[trips.data,page]);
  useEffect(()=>{setNotice(false);setRetailOrder(null);},[page]);
  const bookings=page==='bookings';
  const sum = useLoad(() => driver ? Promise.resolve(undefined) : api<Summary>('/ops/summary'), [driver], { every: 30_000 });
  const [intake,setIntake]=useState<{customer?:Customer;student?:number}>();
  const [tasks,setTasks]=useState<CounterTask[]>([]);
  const [batch,setBatch]=useState(false);
  const enqueue=(entries:CounterTask[])=>{
    setTasks(current=>{
      const map=new Map(current.map(task=>[task.key,task]));
      for(const entry of entries)map.set(entry.key,entry);
      return Array.from(map.values());
    });
  };
  const removeTask=(key:string)=>setTasks(current=>current.filter(task=>task.key!==key));
  const finishTask=(id:number)=>{
    if(tasks.some(task=>task.order===id)){
      removeTask('order-'+id);
      setOrderId(null);
    }
    refresh();
  };
  const received=(order:Order)=>{
    const key='intake-'+order.student_id;
    if(tasks.some(t=>t.key===key)){
      removeTask(key);
      if(isAwaiting(order))enqueue([queueOrder(order)]);
    }
    setIntake(undefined);
    refresh();
  };
  const [chatId,setChatId]=useState<number>();
  const startIntake=(next:{customer?:Customer;student?:number})=>{
    setIntake(next);
    go('counter');
  };
  useEffect(()=>{ if(page!=='counter') setIntake(undefined); },[page]);
  const [orderId, setOrderId] = useState<number | null>(null);
  const [studentId, setStudentId] = useState<number | null>(null);
  const [complaintId, setComplaintId] = useState<number | null>(null);
  const [issueTab, setIssueTab] = useState<'complaints'|'assigned'>('complaints');
  const [issueVersion, setIssueVersion] = useState(0);
  const dashboard=useDashboard(canProcess,issueVersion);
  const place=dashboard.data?.find(w=>String(w.id)===selectedWorkspace());
  const [menu, setMenu] = useState(false);
  const [shiftOpen, setShiftOpen] = useState(false);
  const [retailOrder,setRetailOrder]=useState<Order|null>(null);
  const s = sum.data;
  useScrollTop(page || '');
  const isAdmin = user.role === 'ADMIN';
  const refresh = () => { void sum.reload(); setIssueVersion(value => value + 1); };

  return (
    <div className="sf-shell">
      <header className="sf-top">
        <Brand sub={driver ? "Delivery" : canReceive ? translate("Counter") : "Staff"} />
        {locationPicker}
        {canSupport && <IconButton className="issue-shortcut" icon="help" label="Issues" badge={s?.open_complaints} onClick={()=>go('issues')}/>}
        {s && (
          <p className="sf-today" aria-label={translate("Today at the counter")}>
            <span><b>{s.today.received}</b>{" "}{translate("in")}</span>
            <span><b>{kg(s.today.kg)}</b></span>
            <span><b>{s.today.delivered}</b>{" "}{translate("out")}</span>
          </p>
        )}
        <button className="sf-user" onClick={() => setMenu(true)} aria-label={translate("Account menu")}><span className="avatar">{user.name.split(' ').map(x => x[0]).slice(0, 2).join('')}</span></button>
      </header>
      {notice && trips.data?.pending ? <div className="booking-alert" role="alert">
        <button onClick={()=>{setNotice(false);go('bookings');}}>New pickup requests · {trips.data.pending} pending →</button>
        <IconButton icon="x" label="Dismiss" onClick={()=>setNotice(false)}/>
      </div> : null}
      <main className="sf-main">
        {!page && <section className="sf-page">
          {canBook && trips.loading ? <Loading/> : trips.error ? <ErrorNote error={trips.error} retry={trips.reload}/> :
            <Empty icon="lock" title="No tasks available">Ask your administrator to check your access for this location.</Empty>}
        </section>}
        {page!=='scan' && tasks.length>0 && <Button icon="scan" onClick={()=>go('scan')}>Back to scan queue ({tasks.length})</Button>}
        {page === 'dashboard' && <OrderDashboard dashboard={dashboard} currentId={Number(selectedWorkspace())}
          bookings={pages.includes('bookings') ? ()=>go('bookings') : undefined} canChat={canChat} onQueue={onQueue}
          newOrder={canReceive ? ()=>go('counter') : undefined}/>}
        {bookings && !canReceive && <section className="sf-page">
          <h1>{driver ? 'My pickups and deliveries' : 'Bookings'}</h1>
          <DeliveryQueue openOrder={setOrderId} revision={issueVersion}/>
        </section>}
        {canReceive && (page === 'counter' || bookings) && retail && (retailOrder ? <Created onSigned={finishTask} o={retailOrder} onNext={()=>setRetailOrder(null)} onOpen={()=>setOrderId(retailOrder.id)}/> :
          !s ? sum.error ? <ErrorNote error={sum.error} retry={sum.reload}/> : <Loading/> :
          <RetailCounter initialCustomer={intake?.customer} key={page} bookings={bookings} tripRevision={issueVersion} openOrder={setOrderId} settings={s.settings} services={s.services} onCreated={order=>{setRetailOrder(order);received(order);}}/>)}
        {canReceive && (page === 'counter' || bookings) && !retail && (s ? <Counter onSigned={finishTask} initialStudent={intake?.student} key={page} session={s.office_session} preferred={s.preferred_office} staffId={user.id} bookings={bookings} tripRevision={issueVersion} settings={s.settings} services={s.services} offices={s.laundry_offices ?? []}
          onCreated={received} openOrder={setOrderId} openStudent={setStudentId} pending={s.pending_students} notices={s.announcements} />
          : <div className="sf-page"><h1>{translate("New order")}</h1>{sum.error ? <ErrorNote error={sum.error} retry={sum.reload} /> : <Loading />}</div>)}
        {page === 'scan' && <UniversalScan {...{tasks,batch,setBatch,enqueue,removeTask}} paused={!!orderId} startIntake={canReceive ? startIntake : undefined} canHandOver={canHandOver} retail={retail} settings={s?.settings} onDone={refresh} openOrder={setOrderId} isAdmin={isAdmin} />}
        {page === 'orders' && <Orders key={parts.slice(1).join('/')} retail={retail} onChanged={refresh} openOrder={setOrderId}
          onHandover={canHandOver ? orders=>{enqueue(orders.map(queueOrder));setBatch(true);go('scan');} : undefined} openChat={setChatId} place={place} initialLane={parts[1]} office={/^\d+$/.test(parts[2] ?? '') ? Number(parts[2]) : undefined} canChat={canChat} revision={issueVersion}/>}
        {page === 'students' && canChat && <ActiveCustomers openChat={setChatId} openOrder={setOrderId} revision={issueVersion}/>}
        {page === 'students' && retail && <div id="directory" className="sf-page"><h2>Customer directory</h2><CustomersList showHeading={false} openOrder={setOrderId}/></div>}
        {page === 'students' && !retail && <Students canEnrol={can('create') && canEnrol} openStudent={setStudentId} pending={s?.pending_students ?? 0} roomChanges={s?.room_changes ?? 0} />}
        {page === 'issues' && <div className="sf-page">
          <header className="row-between"><h1>{translate("Issues")}</h1><small>{s?.open_complaints ?? '–'} open</small></header>
          <Segmented label={translate("Issues")} value={issueTab} onChange={setIssueTab}
            options={[{ value:'complaints',label:'Complaints' }, { value:'assigned',label:'Assigned to me' }]}/>
          {issueTab === 'complaints' ? <ComplaintsBoard onOpenOrder={setOrderId} onChat={canChat ? setChatId : undefined}/> :
            <Exceptions personal version={issueVersion} openSource={({kind,id}) => {
              if (kind === 'ORDER') setOrderId(id);
              else if (kind === 'STUDENT') setStudentId(id);
              else setComplaintId(id);
            }}/>}
        </div>}
      </main>
      <nav className="sf-tabs" data-trips={pages.includes('bookings')} aria-label={translate("Counter")}>
        {canProcess && <Tab to="" icon="home" label="Dashboard" on={page==='dashboard'}/>}
        {canProcess && <Tab to="orders" icon="list" label={translate("Orders")} on={page === 'orders'} badge={s ? s.open.ready+s.open.late : 0}/>}
        {canScan && <Tab to="scan" icon="qr" label="Scan" on={page === 'scan'}/>}
        {pages.includes("bookings") && <Tab to="bookings" icon="truck" label={driver?"My trips":"Bookings"} on={bookings} badge={trips.data?.pending}/>}
        {canReceive && <Tab to="counter" icon="plus" label={translate("New order")} on={page === 'counter'}/>}
        {canSupport && <Tab to="students" icon="users" label={retail?translate("Customers"):translate("Students")} on={page === 'students'} badge={(place?.counts.messages ?? 0) + (s?.pending_students ?? 0) + (s?.room_changes ?? 0)} alert/>}
        {canSupport && <Tab to="issues" icon="help" label={translate("Issues")} on={page === 'issues'} badge={s?.open_complaints} alert/>}
        {/* Computer only: today's numbers and the account, under the menu */}
        {s && (
          <div className="sf-side-stats" aria-label={translate("Counter today")}>
            <h2>{translate("Today")}</h2>
            <dl>
              <div><dt>{translate("Taken in")}</dt><dd>{s.today.received}</dd></div>
              <div><dt>{translate("Weight")}</dt><dd>{kg(s.today.kg)}</dd></div>
              <div><dt>{translate("Handed back")}</dt><dd>{s.today.delivered}</dd></div>
            </dl>
            <h2>{translate("Now")}</h2>
            <dl>
              <div><dt>{translate("Received")}</dt><dd>{s.open.received}</dd></div>
              <div><dt>{translate("Washing")}</dt><dd>{s.open.washing}</dd></div>
              <div><dt>{translate("On the shelf")}</dt><dd>{s.open.ready}</dd></div>
              <div className={s.open.late ? 'late' : ''}><dt>{translate("Late")}</dt><dd>{s.open.late}</dd></div>
            </dl>
          </div>
        )}
        <button type="button" className="sf-side-user" onClick={() => setMenu(true)}>
          <span className="avatar">{user.name.split(' ').map(x => x[0]).slice(0, 2).join('')}</span>
          <span><b>{user.name}</b><small>{title} · {user.login_id}</small></span>
        </button>
      </nav>
      {complaintId && <ComplaintSheet id={complaintId} close={() => setComplaintId(null)} onChanged={refresh}
        onOpenOrder={id => { setComplaintId(null); setOrderId(id); }}/>}
      {chatId && <OrderSheet key={chatId} initialChat id={chatId} isAdmin={isAdmin} payFirst={s?.settings.pay_before_pickup ?? true} close={()=>setChatId(undefined)} onChanged={refresh}/>}
      {orderId && <OrderSheet key={orderId} id={orderId} onHandedOver={()=>finishTask(orderId)} onReceived={()=>finishTask(orderId)} isAdmin={isAdmin} payFirst={s?.settings.pay_before_pickup ?? true} close={() => setOrderId(null)} onChanged={refresh} />}
      {studentId && <StudentSheet id={studentId} isAdmin={isAdmin} close={() => setStudentId(null)} onChanged={refresh} onOpenOrder={id => { setStudentId(null); setOrderId(id); }} />}
      {shiftOpen && <CounterShiftClose close={() => setShiftOpen(false)} />}
      {menu && (
        <Sheet title={user.name} onClose={() => setMenu(false)} size="sm">
          <div className="stack">
            <LanguagePicker /><ThemePicker/>
            <p className="muted">{title} · {user.login_id}</p>
            <details className="pw-details"><summary>{translate("Change password")}</summary><ChangePassword user={user} onDone={u => { onUser(u); setMenu(false); }} /></details>
            <a className="btn btn-quiet btn-block" href="guide/staff.html"><Icon name="help" size={18} />{translate("Guide for staff and admin")}</a>
            {can("billing","create") && !driver && <Button block icon="rupee" onClick={() => { setMenu(false); setShiftOpen(true); }}>{translate("Close shift")}</Button>}
            {isAdmin && onAdmin && <Button block icon="chart" onClick={() => { setMenu(false); onAdmin(); }}>{translate("Back to admin office")}</Button>}
            <Button block tone="danger" icon="logout" onClick={onSignOut}>{translate("Sign out")}</Button>
          </div>
        </Sheet>
      )}
    </div>
  );
}

function Tab({ to, icon, label, on, badge, alert }: { to: string; icon: IconName; label: string; on: boolean; badge?: number; alert?: boolean }) {
  return (
    <a data-tab={to} href={`#/${to}`} className={on ? 'on' : ''} aria-current={on ? 'page' : undefined}>
      <span className="tab-icon"><Icon name={icon} size={24} />{!!badge && <i className={`dot-badge${alert ? ' alert' : ''}`}>{badge > 99 ? '99+' : badge}</i>}</span>
      {translate(label)}
    </a>
  );
}

/* --------------------------------------------------------------- counter */

type Quote = InvoiceQuote & { expected_at:string; cooldown_override_until?: string | null };
/** The server's answer when an order is over a free limit: remove kg, or (if allowed) charge for them. */
type OverLimit = { lineIndex:number; code: 'OVER_LIMIT'; extra_kg: number; keep_kg: number; can_charge: boolean; extra_charge?: number; rate?: number };

function Counter({ onSigned,initialStudent,session,preferred,staffId, bookings, tripRevision, settings, services, offices, onCreated, openOrder, openStudent, pending, notices }: { onSigned:(id:number)=>void;initialStudent?:number;session:string;preferred?:number;staffId:number;bookings:boolean;tripRevision:number; settings?: OpsSettings; services: Service[]; offices: LaundryOffice[]; onCreated: (order:Order) => void; openOrder: (id: number) => void; openStudent: (id: number) => void; pending: number; notices: Announcement[] }) {
  const [booking,setBooking]=useState<Booking>();
  const [student, setStudent] = useState<CounterStudent | null>(null);
  const [created, setCreated] = useState<Order | null>(null);
  const officeKey = 'ej-office-'+staffId+'-'+selectedWorkspace();
  const [officeChoice,setOfficeChoice]=useState<number|undefined>(()=>{
    try{
      const saved=JSON.parse(localStorage.getItem(officeKey)||'null');
      if(saved?.session===session && offices.some(o=>o.id===saved.id))return saved.id as number;
      return preferred??Number(saved?.id);
    }catch{return preferred;}
  });
  const office=offices.length===1?offices[0]:offices.find(o=>o.id===officeChoice);
  useEffect(()=>{
    if(!office)return;
    try{localStorage.setItem(officeKey,JSON.stringify({session,id:office.id}));}catch{/* Private browsing */}
  },[officeKey,session,office?.id]);
  const [pendingScan,setPendingScan]=useState(initialStudent);
  if (created) return <Created onSigned={onSigned} o={created} onNext={() => { setCreated(null); setStudent(null); setBooking(undefined); }} onOpen={() => openOrder(created.id)} />;
  return (
    <div className="sf-page counter">
      <header className="intake-heading">
        <h1>{bookings?"Bookings":translate("New order")}</h1>
        {!!offices.length && <div className="intake-office" title={office?.location}>
          <Icon name="building" size={18}/>
          {offices.length>1 && !student ?
            <select aria-label={translate("Drop-off office")} value={office?.id??''} onChange={e=>setOfficeChoice(Number(e.target.value))}>
              <option disabled value="">{translate("Choose a laundry office")}</option>
              {offices.map(row=><option value={row.id} key={row.id}>{row.name}</option>)}
            </select>:<strong>{office?.name}</strong>}
          {office && <small>{office.location}</small>}
        </div>}
      </header>
      {bookings && !student && <DeliveryQueue openOrder={openOrder} revision={tripRevision} receive={async b=>{
        if(offices.length && !office) throw new Error(translate('Choose a laundry office'));
        const picked=await api<CounterStudent>('/ops/students/'+b.user_id+'?dropoff=1'+(office?'&laundryOfficeId='+office.id:''));
        setBooking(b);setStudent(picked);
      }}/>}
      {booking && <p>{translate('Home pickup')} · {booking.address} · {booking.service_name} {booking.instructions}</p>}
      {offices.length > 0 && !office ? <p className="muted">{translate("Choose the office where you are taking laundry.")}</p> : !student ? bookings ? null : (
          <div className="counter-cols intake-start">
            <section className="counter-find">
              <h2>{translate("Find a student")}</h2>
              <p className="muted">{translate("Use Scan for a student QR, or search by ID card, name or room.")}</p>
              <FindStudent initialStudent={pendingScan} consumed={()=>setPendingScan(undefined)} key={office?.id} officeId={office?.id} onFound={setStudent} />
            </section>
            {(pending > 0 || notices.length > 0) &&
            <div className="counter-side">
              {pending > 0 && <button className="sf-callout" onClick={() => go('students')}><Icon name="card" />{plural(pending, 'student')}{" "}{translate("waiting for approval")}<Icon name="next" size={18} /></button>}
              {notices.map(n => <p key={n.id} className="sf-notice"><Icon name="megaphone" size={18} /><span><b>{n.title}</b> {n.body}</span></p>)}
            </div>}
          </div>
      ) : (
        student.status==='ACTIVE' && student.photo_review && student.photo_review!=='APPROVED' ?
          <FirstDropoff key={[student.id,student.photo,student.photo_review].join('/')} student={student}
            onStudent={setStudent} change={()=>{setBooking(undefined);setStudent(null)}} details={()=>openStudent(student.id)}/> :
        <OrderForm booking={booking} student={student} officeId={office?.id} settings={settings} services={services} onChangeStudent={() => {setBooking(undefined);setStudent(null);}} onStudent={setStudent}
          onCreated={o => { setCreated(o); onCreated(o); }} openOrder={openOrder} openStudent={openStudent} />
      )}
    </div>
  );
}

function FindStudent({ initialStudent,consumed,officeId, onFound }: { initialStudent?:number; consumed:()=>void; officeId?: number; onFound: (s: CounterStudent) => void }) {
  const [code, setCode] = useState('');

  const [suggestions, setSuggestions] = useState<Student[] | null>(null);
  const { busy, error, setError, submit } = useFormAction();

  const lookupVersion = useRef(0);
  useEffect(() => () => { lookupVersion.current++; }, []);
  const officeQuery = officeId ? `&laundryOfficeId=${officeId}` : '';
  const lookup = async (value = code) => {
    if (!value.trim()) return;
    consumed();

    const version = ++lookupVersion.current;
    setSuggestions(null);
    const r = await submit(() => api<{ student: CounterStudent | null; suggestions: Student[] }>(`/ops/students/lookup?code=${encodeURIComponent(value)}${officeQuery}`));
    if (!r || version !== lookupVersion.current) return;
    if (r.student) onFound(r.student);
    else { setSuggestions(r.suggestions); if (!r.suggestions.length) setError(translate("No student with ID “{value1}”. Ask them to register on the website first.", { value1: value })); }
  };
  const pick = async (id: number) => {
    const version = ++lookupVersion.current;
    const r = await submit(() => api<CounterStudent>(`/ops/students/${id}?dropoff=1${officeQuery}`));
    if (r && version === lookupVersion.current) { consumed(); onFound(r); }
  };
  useEffect(()=>{
    if(initialStudent) void pick(initialStudent);
  },[]);
  return (
    <div className="find">
      <form className="find-row" onSubmit={(e: FormEvent) => { e.preventDefault(); void lookup(); }}>
        <label className="sr-only" htmlFor="idcard">{translate("ID card no., name or room")}</label>
        <input id="idcard" className="find-input" value={code} onChange={e => { lookupVersion.current++; setCode(e.target.value); setSuggestions(null); setError(''); }}
          placeholder={translate("ID card no., name or room")} autoCapitalize="characters" autoComplete="off" spellCheck={false} enterKeyHint="search" />
        <Button tone="primary" size="lg" busy={busy} icon="search" aria-label={translate("Find student")} />
      </form>

      {error && <ErrorNote error={error} />}
      {suggestions && suggestions.length > 0 && (
        <ul className="suggest">
          {suggestions.map(s => (
            <li key={s.id}><button onClick={() => pick(s.id)}>
              <b>{s.name}</b><span>{s.id_card_no}, {s.hostel_name}{translate(", room")}{" "}{s.room_no}</span>
              {s.status !== 'ACTIVE' && <span className={`pill acc-${s.status.toLowerCase()}`}>{s.status === 'PENDING' ? translate("Not approved") : s.status.toLowerCase()}</span>}
            </button></li>
          ))}
        </ul>
      )}

    </div>
  );
}

function OrderForm({ booking, student, officeId, settings, services, onChangeStudent, onStudent, onCreated, openOrder, openStudent }: {
  booking?:Booking; student: CounterStudent; officeId?: number; settings?: OpsSettings; services: Service[]; onChangeStudent: () => void; onStudent: (s: CounterStudent) => void; onCreated: (o: Order) => void; openOrder: (id: number) => void; openStudent: (id: number) => void;
}) {
  const [items,setItems]=useState<InvoiceLine[]>([blankLine(booking?.service_id??services[0]?.id)]);
  const [express, setExpress] = useState(false);
  const [note, setNote] = useState('');
  const [tag, setTag] = useState('');
  const [acceptExtra, setAcceptExtra] = useState(false);
  const [cooldown, setCooldown] = useState(student.cooldown);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteError, setQuoteError] = useState('');
  const [over, setOver] = useState<OverLimit | null>(null);
  const rid = useRef(requestId());
  const { busy, error, setError, submit } = useFormAction();
  const approve = useAction();
  const hosteler=student.plan.hosteler;
  const c=items.reduce((total,line)=>total+line.clothesCount,0);
  const w=items.reduce((total,line)=>total+line.weightKg,0);
  const ready=items.every(line=>{
    const service=services.find(row=>row.id===line.serviceId);
    return service && (line.tagNo===undefined||!!line.tagNo.trim()) && line.clothesCount>0 && (service.unit!=='KG' || line.weightKg>0) && (!service.garment_rates?.length || !!line.garment);
  });
  const cardNeeded=!!settings?.card_required;
  const cardMissing = cardNeeded && items.some(line => !line.tagNo?.trim() && !tag);
  const cooldownBlocked = !!cooldown;
  const body = () => ({ bookingId:booking?.id, studentId:student.id,laundryOfficeId:officeId,items,express,acceptExtra,tagNo:tag });
  const quoteKey=JSON.stringify(body());
  const [pricedKey,setPricedKey]=useState('');
  const [refreshQuote,setRefreshQuote]=useState(0);
  const showCooldown = (e: ApiError) => {
    setCooldown({ until: e.details!.cooldown_until, timezone: e.details!.timezone });
  };
  useEffect(()=>{
    let current=true;
    setQuote(null); setOver(null); setQuoteError('');
    if(!ready || student.status!=='ACTIVE') return;
    const timer=setTimeout(()=>{
      api<Quote>('/ops/campus/quote',{body:JSON.parse(quoteKey)}).then(r=>{
        if(current){
          setQuote(r);
          setPricedKey(quoteKey);
          if (!r.cooldown_override_until) setCooldown(null);
        }
      }).catch((e:ApiError)=>{
        if(!current) return;
        if (e.details?.code === 'STUDENT_COOLDOWN') { showCooldown(e); return; }
        if(e.details?.code==='OVER_LIMIT') setOver(e.details as OverLimit);
        setQuoteError(e.message);
      });
    },250);
    return ()=>{current=false;clearTimeout(timer);};
  },[quoteKey,ready,student.status,refreshQuote]);
  useEffect(() => {
    if (!cooldown) return;
    const timer = window.setInterval(() => {
      if (Date.parse(cooldown.until) > Date.now()) return;
      window.clearInterval(timer);
      setCooldown(null);
      setRefreshQuote(n => n + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldown]);

  const take = async (e: FormEvent) => {
    e.preventDefault();
    if (cooldownBlocked || !quote || pricedKey !== quoteKey || !!quoteError || cardMissing) return;
    const o = await submit(async () => {
      try {
        return await api<Order>('/ops/campus/orders', { body: { ...body(), note, quotedAmount:quote?.amount, requestId: rid.current } });
      } catch (e) {
        if (e instanceof ApiError && e.details?.code==='PRICE_CHANGED') {
          setQuote(null);
          setRefreshQuote(n=>n+1);
        }
        if (e instanceof ApiError && e.details?.code === 'STUDENT_COOLDOWN') {
          setQuote(null);
          showCooldown(e);
        }
        throw e;
      }
    });
    if (o) { rid.current = requestId(); onCreated(o); }
  };
  const approveNow = async () => {
    const r = await approve.run(() => api<CounterStudent>(`/ops/students/${student.id}/review`, {
      body: { decision: 'APPROVE', registrationFingerprint: student.registration_fingerprint },
    }), translate("{value1} approved", { value1: student.name }));
    if (r) onStudent(r);
  };
  const keepWithin = () => { if (!over) return; setItems(items.map((line,i)=>i===over.lineIndex ? {...line,weightKg:over.keep_kg} : line)); setError(''); };
  const blocked = student.status !== 'ACTIVE';
  const walkIn = student.kind === 'WALKIN';
  return (
    <form className="order-form" onSubmit={take}>
      <div className="who intake-student">
        <StudentLine o={{ student_name: student.name, id_card_no: walkIn ? 'walk-in' : student.id_card_no, hostel_name: walkIn ? student.mobile : student.hostel_name, room_no: walkIn ? '-' : student.room_no, mobile: student.mobile, student_photo: student.photo }} photoSize={56} />
        <div className="who-actions">
          <Button size="sm" type="button" onClick={() => openStudent(student.id)}>{translate("Details")}</Button>
          <Button size="sm" type="button" icon="swap" onClick={onChangeStudent}>{translate("Change")}</Button>
        </div>
      </div>
      {!hosteler && <p className="plan-line"><Icon name="alert" size={16} />{translate(student.plan.label)}.</p>}
      {hosteler && <p className="who-usage">{translate("This month:")}{" "}{plural(student.usage.orders, 'order')}, {kg(student.usage.kg)}{student.usage.kg_limit ? translate(" of {value1}", { value1: kg(student.usage.kg_limit) }) : ''}. {student.open.length ? translate("{value1} in progress.", { value1: plural(student.open.length, 'order') }) : translate("Nothing in progress.")}</p>}
      {student.open.length > 0 && (
        <ul className="who-open">
          {student.open.map(o => <li key={o.id}><button type="button" onClick={() => openOrder(o.id)}><b>{o.basket_cards || o.tag_no || o.order_no}</b><span>{o.service_name ? `${o.service_name}, ` : ''}{o.clothes_count}{" "}{translate("clothes")}</span><StatusPill status={o.status} delivery={o.delivery_state} /></button></li>)}
        </ul>
      )}
      {cooldown && <div className="approve-box">
        <p role="status"><b>{translate("Student cooldown")}</b>{" "}{translate("· Next drop-off from")}{" "}{new Date(cooldown.until).toLocaleString(uiLocale(), {
          timeZone: cooldown.timezone, dateStyle: 'medium', timeStyle: 'short',
        })}{" "}{translate("(campus time).")}</p>
      </div>}

      {blocked ? (
        student.status === 'PENDING' ? (
          <div className="approve-box">
            <p><b>{translate("Not approved yet.")}</b>{" "}{translate("Match the ID card with the university portal, then approve to take the order.")}</p>
            <StudentFacts s={student} />
            <Button tone="good" size="lg" block icon="check" busy={approve.busy} type="button" onClick={approveNow}>{translate("Details match, approve")}</Button>
            <Button block type="button" onClick={() => openStudent(student.id)}>{translate("Reject or edit")}</Button>
          </div>
        ) : <ErrorNote error={translate("This account is {value1}{value2}. Orders cannot be taken.", { value1: student.status.toLowerCase(), value2: student.review_note ? `: ${student.review_note}` : '' })} />
      ) : !services.length ? <ErrorNote error={translate("No services are available in this workspace.")} /> : (
        <>
          <div className="of-cols">
          <div className="of-fields">
          <InvoiceItems quick services={services} items={items} onChange={lines=>{setItems(lines);setAcceptExtra(false);}}
            basket={<DefaultBasketCard value={tag} onChange={setTag} required={cardNeeded} />} />
          <div className="intake-options">
          {settings?.express_enabled && (
            <Segmented label={translate("Speed")} value={express ? 'EXPRESS' : 'REGULAR'} onChange={v => setExpress(v === 'EXPRESS')} options={[{ value: 'REGULAR', label: 'Regular' }, { value: 'EXPRESS', label: `Express, ${rupees(settings.express_fee)}` }]} />
          )}
          <details className="note-details" open={!!note}>
            <summary>{translate("Add a note")}</summary>
            <input value={note} onChange={e => setNote(e.target.value)} placeholder={translate("e.g. 1 blanket, white kurta wash separately")} maxLength={200} aria-label={translate("Note")} />
          </details>
          </div>
          </div>

          <div className="of-side">
          {over ? (
            <div className="over-choice" role="group" aria-label={translate("Over the free limit")}>
              <p><Icon name="alert" size={18} /><span>{quoteError}</span></p>
              <div className="over-options">
                {over.keep_kg > 0 && (
                  <button type="button" onClick={keepWithin}>
                    <b>{translate("Take back")}{" "}{kg(over.extra_kg)}</b>
                    <small>{translate("Student keeps some clothes. Order stays free at")}{" "}{kg(over.keep_kg)}.</small>
                  </button>
                )}
                {over.can_charge && (
                  <button type="button" className="pay" onClick={() => setAcceptExtra(true)}>
                    <b>{translate("Charge")}{" "}{rupees(over.extra_charge)}</b>
                    <small>{kg(over.extra_kg)}{" "}{translate("extra at")}{" "}{rupees(over.rate)}{translate("/kg, paid at pickup.")}</small>
                  </button>
                )}
              </div>
            </div>
          ) : (
            <>
              {quoteError && <ErrorNote error={quoteError}/>}
              <InvoiceSummary tabular quote={quote && pricedKey===quoteKey ? quote : null}/>
              {acceptExtra && <button type="button" className="link-btn" onClick={()=>setAcceptExtra(false)}>{translate("Change extra weight")}</button>}
            </>
          )}
          {error && <ErrorNote error={error} />}
          <div className="intake-checkout">
            <span>{plural(c, 'piece')}{w ? ` · ${kg(w)}` : ''}</span>
            {quote && pricedKey === quoteKey && <small>{translate("Ready by")}{" "}{when(quote.expected_at, 'short')}</small>}
            <Button tone="primary" size="lg" block busy={busy} disabled={cooldownBlocked || !quote || pricedKey!==quoteKey || !!quoteError || cardMissing}>{translate("Take order")}</Button>
          </div>
          </div>
          </div>
        </>
      )}
    </form>
  );
}

function Created({ o, onNext, onOpen,onSigned }: { onSigned:(id:number)=>void;o: Order; onNext: () => void; onOpen: () => void }) {
  const next = useRef<HTMLButtonElement>(null);
  const retail = o.customer_type === 'NON_STUDENT';
  const rules = useSignRules();
  const [signed, setSigned] = useState(false);
  // When the student must sign, don't put the focus on "Next student".
  useEffect(() => { if (!rules.sign_dropoff || o.customer_kind === 'WALKIN') next.current?.focus(); }, [rules.sign_dropoff, o.customer_kind]);
  return (
    <div className="sf-page created" role="status">
      {o.tag_no ? <>
        <p className="created-label">{o.basket_cards ? translate("Basket cards assigned") : translate("Basket card assigned")}</p>
        <p className={`created-no${o.basket_cards ? ' multi-basket' : ''}`}>{o.basket_cards || o.tag_no}</p>
        <p className="created-sub">{translate("Order no.")}{" "}{o.order_no}</p>
      </> : <>
        <p className="created-label">{translate("Order taken. Write this on the bag tag:")}</p>
        <p className="created-no">{o.order_no}</p>
      </>}
      <p className="created-meta">{o.student_name}{retail ? ` · ${o.mobile || ''}` : translate(", room {value1}", { value1: o.room_no })}. {serviceLine(o)}: {plural(o.clothes_count, 'piece')}{Number(o.weight_kg) > 0 ? `, ${kg(o.weight_kg)}` : ''}{o.amount ? `. ${rupees(o.amount)} ${o.payment_status==='PAID'?'paid by '+(o.paid_method || o.intake_mode):'due at pickup'}` : ''}.</p>
      <p className="created-sub">{o.customer_kind === 'WALKIN' ? translate("Walk-in: tell them the order no. They show it at pickup.") : retail ? translate("The digital slip is on the customer’s phone.") : translate("The digital slip is already on the student’s phone.")}</p>
      {rules.sign_dropoff && o.customer_kind !== 'WALKIN' && !signed && <CodeEntry o={o} kind="DROPOFF" onDone={() => {setSigned(true);onSigned(o.id);}} />}
      {signed && <div className="code-done"><Icon name="check" size={22} /><span><b>{translate("Confirmed by the")}{" "}{retail?translate("customer"):translate("student")}</b><small>{translate("They gave the code from their phone.")}</small></span></div>}
      <Button ref={next} tone={rules.sign_dropoff && !signed && o.customer_kind !== 'WALKIN' ? 'quiet' : 'primary'} size="lg" block icon="plus" onClick={onNext}>{rules.sign_dropoff && !signed && o.customer_kind !== 'WALKIN' ? translate("Next {value1} (not confirmed yet)", { value1: retail?'customer':'student' }) : retail?translate("Next customer"):translate("Next student")}</Button>
      <Button block onClick={onOpen}>{translate("Open this order")}</Button>
    </div>
  );
}

/* ----------------------------------------------------------------- pickup */

function UniversalScan({ retail, settings, onDone, openOrder, isAdmin, startIntake, canHandOver,tasks,batch,setBatch,enqueue,removeTask,paused }: {
  tasks:CounterTask[];batch:boolean;setBatch:(v:boolean)=>void;enqueue:(entries:CounterTask[])=>void;removeTask:(key:string)=>void;paused:boolean;
  retail:boolean; settings?:OpsSettings; onDone:()=>void; openOrder:(id:number)=>void; isAdmin:boolean;
  startIntake?: (next:{customer?:Customer;student?:number})=>void; canHandOver:boolean;
}) {
  const [code, setCode] = useState('');
  const [scan, setScan] = useState(true);
  const [resume,setResume]=useState(!paused);
  useEffect(()=>{
    if(paused){setResume(false);return;}
    // Let the previous camera stream close and any follow-up navigation settle.
    const timer=setTimeout(()=>setResume(true),250);
    return ()=>clearTimeout(timer);
  },[paused]);
  const [found, setFound] = useState<(Order & Partial<InvoiceQuote>) | null>(null);
  const [handed, setHanded] = useState<Order | null>(null);
  const { busy, error, setError, submit } = useFormAction();
  type Match=Pick<Order,'id'|'order_no'|'status'>;
  const [matches,setMatches]=useState<Match[]>([]);
  const [student,setStudent]=useState<number>();
  const active=useRef(true);
  const inFlight=useRef(false);
  const [feedback,setFeedback]=useState('');
  const buffer=useRef<string[]>([]);
  useEffect(()=>{active.current=true;return ()=>{ active.current=false; };},[]);
  const add=(entries:CounterTask[])=>{
    if(!active.current)return;
    if(!entries.length){setError('No open orders found.');return;}
    enqueue(entries);
    setCode('');
    setFeedback((entries.every(e=>tasks.some(t=>t.key===e.key))?'Already queued · ':'Added · ')+entries[0].title);
  };
  const show=(order:Order & Partial<InvoiceQuote>)=>{
    if(!active.current)return;
    setCode('');
    if(batch && order.via!=='GARMENT'){
      if(order.status==='DELIVERED'||order.status==='CANCELLED')setError(order.order_no+' · '+order.status.toLowerCase());
      else add([queueOrder(order)]);
      return;
    }
    if(order.via!=='GARMENT' && (!canHandOver || ['RECEIVED','WASHING'].includes(order.status))) {
      openOrder(order.id);
    } else setFound(order);
  };
  const lookup = async (raw:string) => {
    const value=raw.trim();
    if(!value || !active.current)return;
    if(inFlight.current){
      if(batch && !buffer.current.includes(value))buffer.current.push(value);
      return;
    }
    if(!batch)setScan(false);
    setMatches([]);
    setStudent(undefined);
    inFlight.current=true;
    try {
      if(value.length>200 || /[\x00-\x1f]/.test(value) || (value.includes(':') && !/^(EJS|EJC|EJ|EJ2|EJG1):/i.test(value))){
        setError('Unrecognised code. Scan an Everjoy ID, slip, basket card or garment tag.');return;
      }
      if(/^EJC:/i.test(value)){
        if(!retail || !startIntake){setError('Customer IDs require retail intake access. Check your workspace.');return;}
        const customer=await submit(()=>api<Customer>('/ops/retail/scan',{body:{code:value}}));
        if(customer && active.current){
          if(!batch)startIntake({customer});
          else {
            const open=canHandOver?await submit(()=>api<{rows:Order[]}>('/ops/orders?status=OPEN&customerId='+customer.user_id)):null;
            add([...(open?.rows??[]).map(queueOrder),{key:'intake-'+customer.user_id,title:customer.name,detail:'New order',customer}]);
          }
        }
        return;
      }
      if(retail && /^EJS:/i.test(value)){setError('Choose a campus workspace to scan a student ID.');return;}
      const result=await submit(()=>api<(Order & Partial<InvoiceQuote>)|{matches:Match[];intakeStudent?:number;studentName?:string}>('/ops/scan',
        {body:{code:value,batch,garmentTags:true,studentLookup:!retail,intake:!!startIntake}}));
      if(!result || !active.current)return;
      if('matches' in result){
        if(batch){
          const entries=result.matches.map(m=>queueOrder({...m,student_name:result.studentName}));
          if(result.intakeStudent && startIntake)entries.push({key:'intake-'+result.intakeStudent,title:result.studentName||value,detail:'New order',student:result.intakeStudent});
          add(entries);
          return;
        }
        if(result.intakeStudent && startIntake && (!result.matches.length ||
          (result.matches.length===1 && result.matches[0].status!=='READY' && /^EJS:/i.test(value)))) {
          startIntake({student:result.intakeStudent});
        } else if(result.intakeStudent && result.matches.length===1 && result.matches[0].status==='READY' && canHandOver && /^EJS:/i.test(value)){
          setStudent(result.intakeStudent);
          setMatches(result.matches);
          await selectOrder(result.matches[0].id);
        }
        else {setStudent(result.intakeStudent);setMatches(result.matches);}
      } else show(result);
    } finally {
      inFlight.current=false;
      const next=buffer.current.shift();
      if(next && active.current)void lookup(next);
    }
  };
  const selectOrder=async(id:number)=>{
    const order=await submit(()=>api<Order & Partial<InvoiceQuote>>('/ops/orders/'+id));
    if(order)show(order);
  };
  const reset=()=>{setFound(null);setHanded(null);setError('');setMatches([]);setStudent(undefined);setCode('');setScan(true);};
  const prompt=retail?'Card or order number':'Card no., order no. or student ID';

  if (handed) return (
    <div className="sf-page created" role="status">
      <p className="created-label">{translate("Handed over")}</p>
      <p className="created-no">{handed.order_no}</p>
      <p className="created-meta">{handed.student_name}: {plural(handed.returned_count ?? 0, 'piece')}{" "}{translate("returned")}{handed.payment_status === 'PAID' ? translate(", {value1} received", { value1: rupees(handed.amount) }) : ''}.</p>
      <Button tone="primary" size="lg" block icon="scan" onClick={reset}>{translate("Scan next slip")}</Button>
    </div>
  );

  return (
    <div className="sf-page pickup">
      <header className="row-between"><h1>Scan</h1>
        {!found && <Button icon="list" aria-pressed={batch} disabled={busy} onClick={()=>{reset();setFeedback('');setBatch(!batch);}}>{batch?'Single scan':'Batch scan'}</Button>}
      </header>
      {batch && !found && <p className="muted">Keep scanning, then choose anyone who’s ready. Closing their order keeps it in the queue.</p>}
      {tasks.length>0 && <section aria-label="Counter queue">
        <div className="row-between" aria-live="polite"><h2 className="sub">Waiting · {tasks.length}</h2>
          <small>{feedback}</small>
        </div>
        <div className="counter-tasks">{tasks.map(task=><div key={task.key}>
          <button disabled={busy} onClick={()=>task.order?openOrder(task.order):startIntake?.(task)}>
            <b>{task.title}</b><small>{task.detail}</small>
          </button>
          <IconButton icon="x" label={'Remove '+task.title+' '+task.detail} onClick={()=>removeTask(task.key)}/>
        </div>)}</div>
      </section>}
      {!found ? (
        <>
          {paused||!resume?null:scan ? <Scanner continuous={batch} hint="Point at an Everjoy ID, slip, garment tag or basket card" onResult={lookup} /> : <Button size="lg" block icon="camera" disabled={busy} onClick={reset}>Scan again</Button>}
          <form className="find-row" onSubmit={e => { e.preventDefault(); void lookup(code); }}>
            <label className="sr-only" htmlFor="orderno">{prompt}</label>
            <input id="orderno" maxLength={200} disabled={busy} className="find-input upper" value={code} onChange={e=>{setMatches([]);setCode(e.target.value);setError('')}} placeholder={prompt} autoCapitalize="characters" autoComplete="off" spellCheck={false} />
            <Button tone="primary" size="lg" busy={busy} icon="search" aria-label={translate("Find order")} />
          </form>
          {error && <ErrorNote error={error} />}
          {!!matches.length && <section className="stack">
            <h2 className="sub">Choose the order</h2>
            {student && startIntake && <Button tone="primary" icon="plus" disabled={busy} onClick={()=>startIntake({student})}>New order for this student</Button>}
            {matches.map(o=><Button key={o.id} disabled={busy} onClick={()=>selectOrder(o.id)}>
              {o.order_no} · {o.status==='READY'?'Ready for pickup':o.status.toLowerCase()}
            </Button>)}
          </section>}
        </>
      ) : (
        <div className="stack">
          <div className="pick-head">
            {found.tag_no && <span className={`pick-no card-no${found.basket_cards ? ' multi-basket' : ''}`}>{found.basket_cards || found.tag_no}</span>}
            <span className={found.tag_no ? 'pick-sub' : 'pick-no'}>{found.order_no}</span>
            <StatusPill status={found.status} delivery={found.delivery_state} late={found.late} />
            <PayPill o={found} />
          </div>
          {found.via === 'GARMENT' ? <GarmentMatch order={found} items={found.items} /> : found.status === 'DELIVERED' ? (
            <div className="stop-box"><Icon name="alert" size={28} /><b>{translate("Already handed over")}</b><p>{when(found.delivered_at, 'short')}{" "}{translate("by")}{" "}{found.delivered_by_name}{translate(". Do not give clothes again.")}</p></div>
          ) : found.status === 'CANCELLED' ? (
            <div className="stop-box"><Icon name="x" size={28} /><b>{translate("This order was cancelled")}</b><p>{found.cancel_reason}</p></div>
          ) : (
            <>
              <div className={`verify${found.via !== 'QR' ? ' strict' : ''}`}>
                <StudentLine o={found} photoSize={96} />
                <p>{found.customer_type==='NON_STUDENT' ? translate("Match the order number, customer name and mobile before handover.") : found.via === 'QR' ? translate("Slip QR verified. Check the face matches the photo and the ID card.")
                  : found.via === 'CARD' ? translate("Found by card {value1}: check the person matches the photo and their ID card before handing over.", { value1: found.matched_card || found.tag_no })
                  : translate("Check the student’s physical ID card before handing over.")}</p>
              </div>
              <HandOver o={found} payFirst={settings?.pay_before_pickup ?? true} isAdmin={isAdmin} onDone={o => { if(o.status==='DELIVERED'){setHanded(o);removeTask('order-'+o.id);}else {setFound(o);toast('Basket handed over · order still open');} onDone(); }} />
            </>
          )}
          {student && startIntake && <Button block icon="plus" onClick={()=>startIntake({student})}>New order for this student</Button>}
          <Button block onClick={() => openOrder(found.id)}>{translate("Order details")}</Button>
          <Button tone="plain" block onClick={reset}>{translate("Scan another")}</Button>
        </div>
      )}
    </div>
  );
}

function OrderRow({o,onOpen,batch,selected,onSelect,onMove,onChat}:{
  o:Order;onOpen:()=>void;batch:boolean;selected:boolean;onSelect?:(on:boolean)=>void;onMove?:()=>void;onChat?:()=>void;
}){
  const card=o.basket_cards || o.tag_no;
  return <li className={'rush-order'+(selected?' selected':'')}>
    {batch && <input type="checkbox" checked={selected} disabled={!onSelect} onChange={e=>onSelect?.(e.target.checked)} aria-label={'Select '+o.order_no+' '+(card??'')}/>}
    <button className="rush-order-open" onClick={onOpen}>
      <span><code>{o.order_no}</code> <StatusPill status={o.status} delivery={o.delivery_state} late={o.late} awaiting={isAwaiting(o)}/></span>
      <b>{o.student_name}{o.hostel_name && ' · '+o.hostel_name+' '+o.room_no}</b>
      <small>{o.service_name || serviceLine(o)} · {o.clothes_count} pcs · {kg(o.weight_kg)} · {o.matched_card?'Invoice ':''}{o.payment_status==='DUE'?'Due ':o.payment_status==='PAID'?'Paid ':''}{rupees(o.amount)}</small>
    </button>
    <div>{card && <code>{card}</code>}
      {onChat ? <Button size="sm" icon="chat" tone="primary" onClick={onChat}>Chat</Button> :
        onMove ? <Button size="sm" tone="primary" onClick={onMove}>{o.status==='RECEIVED'?'Wash':'Mark ready'}</Button> :
        <Button size="sm" onClick={onOpen}>{o.status==='READY'?'Pickup':'Details'}</Button>}
    </div>
  </li>;
}

function Orders({onHandover,retail,onChanged,openOrder,openChat,initialLane,office,canChat,revision,place}:{
  onHandover?:(orders:Order[])=>void;retail:boolean; onChanged:()=>void;openOrder:(id:number)=>void;openChat:(id:number)=>void;
  initialLane?:string;office?:number;canChat:boolean;revision:number;place?:NonNullable<ReturnType<typeof useDashboard>['data']>[number];
}) {
  const {can}=useEmployee();
  const lanes=dashboardLanes.filter(l=>canChat || l.key!=='MESSAGES');
  const lane=lanes.find(l=>l.key===initialLane)?.key ?? 'RECEIVED';
  const filters=useRef<HTMLElement>(null);
  useEffect(()=>{
    // Reveal a deep-linked queue or office without scrolling the whole page.
    filters.current?.querySelectorAll<HTMLElement>('.rush-chips [aria-pressed=true]').forEach(button=>{
      const rail=button.parentElement!;
      const item=button.getBoundingClientRect();
      const bounds=rail.getBoundingClientRect();
      if(item.right>bounds.right || item.left<bounds.left) rail.scrollLeft+=item.left-bounds.left-(bounds.width-item.width)/2;
    });
  },[lane,office,place?.offices.length]);
  const [q,setQ]=useState('');
  const [batch,setBatch]=useState(false);
  const [sel,setSel]=useState<string[]>([]);
  const [offset,setOffset]=useState(0);
  const scope=office===undefined?'':'&laundryOffice='+office;
  const path='/ops/orders?bySlip=1&status='+lane+scope+'&q='+encodeURIComponent(q)+'&limit=100&offset='+offset;
  const list=useLoad(async()=>({...await api<{rows:Order[];total:number}>(path),path}),[path,revision],{every:20_000});
  const data=list.data?.path===path?list.data:undefined;
  const rows=(data?.rows??[]).flatMap((order):Order[]=>{
    if(!order.slips?.length||lane==='MESSAGES')return [order];
    return order.slips.filter(s=>lane==='LATE'?['RECEIVED','WASHING'].includes(s.status):s.status===lane)
      .map(s=>({...order,status:s.status,tag_no:s.tag,matched_card:s.tag,basket_cards:null,service_name:s.services,dropoff_needed:s.received?0:order.dropoff_needed,
        late:s.status==='READY'?0:order.late,clothes_count:s.count,weight_kg:s.weight}));
  });
  const keyOf=(o:Order)=>o.id+'/'+(o.matched_card??'');
  const counts=office===undefined?place?.counts:place?.offices.find(o=>o.id===office)?.counts;
  const {busy,run}=useAction();
  const movable=rows.filter(o=>!isAwaiting(o)).map(keyOf);
  const selected=sel.filter(id=>movable.includes(id));
  const all=!!movable.length && selected.length===movable.length;
  const editable=can('edit') && lane!=='MESSAGES';
  const move=async(keys:string[],status:'WASHING'|'READY')=>{
    if(!keys.length || busy)return;
    const targets=rows.filter(o=>keys.includes(keyOf(o)));
    const ids=targets.map(o=>o.id);
    const slipTags=targets.some(o=>o.matched_card)?targets.map(o=>o.matched_card??null):undefined;
    const result=await run(()=>api<{changed:number}>('/ops/orders/status',{body:{ids,status,slipTags}}));
    if(result){toast(plural(result.changed,'slip')+' moved to '+status.toLowerCase());setSel([]);void list.reload();onChanged();}
  };
  const jump=(next:DashboardLane,id?:number)=>go('orders/'+next+(id===undefined?'':'/'+id));
  return <section ref={filters} className="sf-page orders">
    <header className="row-between">
      <div><h1>Orders</h1><small>{data?rows.length:'…'} slips shown{batch?' · Batch mode on':''}</small></div>
      {editable && <Button icon="list" aria-pressed={batch} onClick={()=>{setSel([]);setBatch(!batch);}}>{batch?'Done':'Batch mode'}</Button>}
    </header>
    <nav className="rush-chips" aria-label="Order status">
      {lanes.map(l=><button key={l.key} aria-pressed={lane===l.key} className={'lane-'+l.count} onClick={()=>jump(l.key,office)}>
        {translate(l.label)} ({counts?.[l.count] ?? '–'})
      </button>)}
    </nav>
    {(place?.offices.length || office!==undefined) ? <nav className="rush-chips small" aria-label="Laundry office">
      <button aria-pressed={office===undefined} onClick={()=>jump(lane)}>All offices</button>
      {place?.offices.map(o=><button key={o.id} aria-pressed={office===o.id} onClick={()=>jump(lane,o.id)}>{o.name}</button>)}
    </nav>:null}
    <input className="filter-input" value={q} onChange={e=>{setQ(e.target.value);setSel([]);setOffset(0);}} placeholder={retail?'Search card, order, name or mobile':'Search card, order, student or room'} aria-label="Search orders"/>
    {batch && !!movable.length && <label className="select-all"><input type="checkbox" checked={all} onChange={()=>setSel(all?[]:movable)}/> Select all shown</label>}
    {list.error && <ErrorNote error={list.error} retry={list.reload}/>}
    {!data ? !list.error && <Loading/> : !rows.length ? <Empty icon="washer" title={q?'No matching orders':'No orders in this queue'}/> :
      <ul className="order-rows">{rows.map(o=><OrderRow key={keyOf(o)} o={o} onOpen={()=>openOrder(o.id)} batch={batch} selected={selected.includes(keyOf(o))}
        onSelect={movable.includes(keyOf(o))?on=>setSel(prev=>on?[...prev,keyOf(o)]:prev.filter(id=>id!==keyOf(o))):undefined}
        onChat={lane==='MESSAGES'?()=>openChat(o.id):undefined}
        onMove={!batch && editable && !isAwaiting(o) && o.status!=='READY'?()=>move([keyOf(o)],o.status==='RECEIVED'?'WASHING':'READY'):undefined}/>)}</ul>}
    {(offset>0 || (data?.total ?? 0)>100) && <div className="row-between">
      <Button disabled={!offset} onClick={()=>{setOffset(offset-100);setSel([]);}}>Previous</Button>
      <Button disabled={offset+100>=(data?.total ?? 0)} onClick={()=>{setOffset(offset+100);setSel([]);}}>Next</Button>
    </div>}
    {!!selected.length && <div className="bulk-bar" role="region" aria-label="Bulk actions">
      <span>{selected.length} selected</span>
      {lane!=='WASHING' && <Button size="sm" busy={busy} onClick={()=>move(selected,'WASHING')}>{lane==='READY'?'Back to washing':'Wash'}</Button>}
      {lane==='READY' && onHandover && <Button size="sm" tone="primary" disabled={busy} onClick={()=>{onHandover((data?.rows??[]).filter(order=>rows.some(o=>o.id===order.id && selected.includes(keyOf(o)))));setSel([]);}}>Batch handover</Button>}
      {lane!=='READY' && <Button size="sm" tone="primary" busy={busy} onClick={()=>move(selected,'READY')}>Mark ready</Button>}
    </div>}
  </section>;
}

function ActiveCustomers({openChat,openOrder,revision}:{openChat:(id:number)=>void;openOrder:(id:number)=>void;revision:number}){
  const [q,setQ]=useState('');
  const [offset,setOffset]=useState(0);
  const key=offset+'&q='+encodeURIComponent(q);
  const list=useLoad(async()=>{
    const get=(status:string)=>api<{rows:Order[];total:number}>('/ops/orders?status='+status+'&limit=10&offset='+
      (status==='MESSAGES'?0:offset)+'&q='+encodeURIComponent(q));
    const [replies,active]=await Promise.all([get('MESSAGES'),get('OPEN')]);
    return {replies,active,key};
  },[key,revision],{every:15_000});
  const data=list.data?.key===key?list.data:undefined;
  const rows=(items:Order[],reply=false)=>items.map(o=><div className="rush-contact" key={o.id}>
    <button onClick={()=>openOrder(o.id)}><b>{o.student_name}</b><small>{o.order_no} · {o.hostel_name || o.service_name} · {o.status.toLowerCase()}</small></button>
    <Button size="sm" tone={reply?'primary':'quiet'} icon="chat" onClick={()=>openChat(o.id)}>Chat</Button>
  </div>);
  return <section className="sf-page rush-people">
    <header className="row-between"><div><h1>Customers</h1>{data && <small>{data.replies.total} chats waiting · {data.active.total} active orders</small>}</div>
      <Button icon="list" onClick={()=>document.getElementById('directory')?.scrollIntoView()}>Directory</Button></header>
    <input className="filter-input" aria-label="Find active orders" placeholder="Search name, mobile, ID or order" value={q} onChange={e=>{setQ(e.target.value);setOffset(0);}}/>
    {list.error ? <ErrorNote error={list.error} retry={list.reload}/> : !data ? <Loading/> : <>
      {offset===0 && !!data.replies.rows.length && <><h2>Needs reply · Chats</h2>{rows(data.replies.rows,true)}
        {data.replies.total>10 && <Button onClick={()=>go('orders/MESSAGES')}>All {data.replies.total} conversations</Button>}</>}
      {(offset>0 || data.active.rows.some(o=>!data.replies.rows.some(r=>r.id===o.id))) && <h2>Active order customers</h2>}
      {rows(data.active.rows.filter(o=>offset>0 || !data.replies.rows.some(r=>r.id===o.id)))}
      {!data.active.total && <p className="muted">{q?'No matches':'No active orders'}</p>}
      {(offset>0 || data.active.total>10) && <div className="row-between">
        <Button disabled={!offset} onClick={()=>setOffset(offset-10)}>Previous</Button>
        <Button disabled={offset+10>=data.active.total} onClick={()=>setOffset(offset+10)}>Next</Button>
      </div>}
    </>}
  </section>;
}

/* --------------------------------------------------------------- students */

function Students({ openStudent, pending, roomChanges, canEnrol }: { canEnrol: boolean; openStudent: (id: number) => void; pending: number; roomChanges: number }) {
  const [view, setView] = useState<'PENDING' | 'ROOMS' | ''>(pending ? 'PENDING' : roomChanges ? 'ROOMS' : '');
  const [input,setInput]=useState('');
  const [q,setQ]=useState('');
  const [adding,setAdding]=useState(false);
  const [claim,setClaim]=useState<ClaimCode>();
  const hostels=useLoad(()=>canEnrol ? api<{hostels:Hostel[]}>('/public/info') : Promise.resolve(undefined),[canEnrol]);
  useEffect(()=>{const timer=setTimeout(()=>setQ(input.trim()),250);return ()=>clearTimeout(timer);},[input]);
  const lookup=async()=>{
    if(view==='ROOMS') {
      const r=await api<{rows:Student[]}>('/ops/room-changes');
      return {rows:r.rows,view,q};
    }
    if(!view && !q) return {rows:[] as Student[],view,q};
    const r=await api<{rows:Student[]}>(`/ops/students?status=${view}&limit=30&q=${encodeURIComponent(q)}`);
    return {rows:r.rows,view,q};
  };
  const loaded=useLoad(lookup,[view,q],{every:30_000});
  const list={...loaded,data:loaded.data?.view===view && (view==='ROOMS' || loaded.data?.q===input.trim())?loaded.data:undefined};
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); };
  return (
    <div id="directory" className="sf-page">
      <div className="row-between"><h1>{translate("Students")}</h1>{canEnrol && <Button icon="plus" disabled={!hostels.data} onClick={()=>setAdding(true)}>{translate("Add student")}</Button>}</div>
      {canEnrol && adding && hostels.data && <OfficeStudentForm endpoint="/ops/enrol-student" hostels={hostels.data.hostels} close={()=>setAdding(false)} done={codes=>{setAdding(false);setClaim(codes[0]);void loaded.reload();}}/>}
      {claim && <Sheet title={translate("Student added")} onClose={()=>setClaim(undefined)}><p>{translate("Give")}{" "}{claim.name}{" "}{translate("their claim code to set up the account.")}</p><strong>{claim.code}</strong><p>{translate("ID card")}{" "}{claim.idCardNo}</p></Sheet>}
      <Segmented label={translate("Show")} value={view} onChange={setView} options={[{ value: 'PENDING', label: `New${pending ? ` (${pending})` : ''}` }, { value: 'ROOMS', label: `Room changes${roomChanges ? ` (${roomChanges})` : ''}` }, { value: '', label: 'Search' }]} />
      {view !== 'ROOMS' && <input className="filter-input" value={input} onChange={e => setInput(e.target.value)} onKeyDown={onKey} placeholder={translate("Search name, ID card, hostel, room or mobile")} aria-label={translate("Search students")} />}
      {!view && !input.trim() ? <p className='muted'>{translate("Enter a student’s details to find their account.")}</p> : list.error ? <ErrorNote error={list.error} retry={list.reload}/> : !list.data ? <Loading /> : !list.data.rows.length ? <Empty icon="users" title={view === 'PENDING' ? translate("No one is waiting") : view === 'ROOMS' ? translate("No room changes waiting") : translate("No students found")}>{view === 'PENDING' ? translate("New sign-ups appear here for you to check against the university portal.") : view === 'ROOMS' ? translate("When a student changes hostel or room in their profile, it waits here for you to check.") : ''}</Empty> : (
        <ul className="student-rows">
          {list.data.rows.map(s => (
            <li key={s.id}><button onClick={() => openStudent(s.id)}>
              <Avatar name={s.name} photo={s.photo} size={40} />
              <span className="sr-who"><b>{s.name}</b><small>{view === 'ROOMS' ? `${s.hostel_name} ${s.room_no} → ${s.pending_hostel_name} ${s.pending_room_no}` : translate("{value1}, {value2}, room {value3}", { value1: s.id_card_no, value2: s.hostel_name, value3: s.room_no })}</small></span>
              {view === 'ROOMS' ? <span className="pill acc-pending">{translate("Check")}</span> : s.status !== 'ACTIVE' ? <span className={`pill acc-${s.status.toLowerCase()}`}>{s.status === 'PENDING' ? translate("Check") : s.status.toLowerCase()}</span> : <small className="sr-month">{s.month_orders}{" "}{translate("this month")}</small>}
              <Icon name="next" size={18} />
            </button></li>
          ))}
        </ul>
      )}
    </div>
  );
}

export { OrderRow };

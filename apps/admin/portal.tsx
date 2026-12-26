import {OpsShell, HeaderContent, useOffice, SymbolIcon} from './ops-shell';
import {PickupSettings} from './pickup-settings';
import { CustomRolesSheet } from './custom-roles';
import { ServiceImport } from './service-import';
import {BillingSettings} from '../../packages/web/billing-settings';
import {blankBilling,type BillingProfile} from '../../packages/shared/billing';
import { EmployeeProvider, useEmployee } from '../../packages/web/employee';
import {employeePortalRole,roleLabels,roleDefaults,permissionLabels,type CustomRole,type EmployeeRole} from '../../packages/shared/access';
import {weekdays,type PickupSchedule,type Hours,type CounterAvailability,type CounterOverride} from '../../packages/shared/store-hours';
import {TableScopeProvider,useTableView} from '../../packages/web/table-view';
import { AdminTable, PageCheck } from '../../packages/web/admin-table';
import { LaundryOffices } from '../../packages/web/laundry-offices';
import { translate, uiLocale } from '../../packages/web/i18n';
import { OfficeStudentForm, type ClaimCode } from '../../packages/web/add-student';
import { StudentCodeEmails } from '../../packages/web/student-code-actions';
import { claimCodeClipboardText } from './claim-code-export';
import { FormEvent, ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Announcement, api, ApiError, blobUrl, Complaint, download, saveDownload, Hostel, Order, Service, Student, User } from '../../packages/web/api';
import { ManagerStats } from '../../packages/web/manager-stats';
import { Campuses, ScopePicker, officeScopes, officeLink, type Place } from '../../packages/web/workspaces';
import { selectedWorkspace, selectWorkspace } from '../../packages/web/platform';
import { ShiftCloses } from '../../packages/web/shift-close';
import { Exceptions, SavedViews } from '../../packages/web/office-workflows';
import { CustomersList } from '../../packages/web/retail-counter';
import { ChangePassword } from '../../packages/web/change-password';
import { ago, kg, planPeriod, plural, rupees, shiftDay, toast, todayKey, useAction, useFormAction, useLoad, useRoute, useScrollTop, when } from '../../packages/web/lib';
import { ComplaintSheet, OrderSheet, SemesterPicker, StudentSheet } from '../../packages/web/ops';
import { GridFrame, useGrid } from '../../packages/web/grid';
import { Avatar, Button, Empty, ErrorNote, Field, Icon, IconButton, IconName, invalidatePaymentInfo, Loading, PayPill, Segmented, Sheet, isAwaiting, StatusPill, Switch } from '../../packages/web/ui';

export type Overview = {
  exceptions?:number;
  ops?:{semesterStart?:string;semesterEnd?:string;hostels:number;twoSided:boolean;delivered:number;upi:number;upi_count:number;overrides:number;verified:number;mismatches:number;finished:number;on_time:number;hours:number|null};
  today: { orders: number; kg: number; delivered: number };
  month: { orders: number; kg: number; revenue: number; students: number };
  open: { in_progress: number; ready: number; late: number; uncollected: number; dues: number; pending_students: number; complaints: number; unsigned?: number; disputed?: number };
  attentionByWorkspace?: { code: string; name: string; open: Overview['open'] }[];
  totals: { students: number; staff: number };
  days: { day: string; orders: number; kg: number }[];
  hostels: { name: string; orders: number; kg: number }[];
  setup: { key: string; label: string; done: boolean }[];
  upi_configured: boolean;
  recent: { action: string; entity_id: string | null; detail: string; created_at: string; actor_name: string | null }[];
};

/** Bottom tab bar on phones: the pages used most; "More" opens the full menu. */
const PHONE_TABS = ['', 'register', 'students', 'exceptions'];
const PORTFOLIO_TABS = ['', 'stats', 'reports', 'campuses'];

const NAV: { key: string; label: string; icon: IconName }[] = [
  { key: '', label: 'Home', icon: 'chart' },
  { key: 'register', label: 'Orders', icon: 'list' },
  { key: 'students', label: 'Students', icon: 'users' },
  { key: 'complaints', label: 'Complaints', icon: 'help' },
  { key: 'exceptions', label: 'Exceptions', icon: 'activity' },
  { key: 'notices', label: 'Notices', icon: 'megaphone' },
  { key: 'stats', label: 'Analytics', icon: 'clock' },
  { key: 'reports', label: 'Reports', icon: 'download' },
  { key: 'campuses', label: 'Workspaces', icon: 'list' },
  { key: 'staff', label: 'Team & access', icon: 'card' },
  { key: 'services', label:'Prices & services', icon:'sliders' },
  { key: 'payments', label:'Payments', icon:'rupee' },
  { key: 'settings', label: 'Workspace settings', icon: 'sliders' },
  { key: 'data', label: 'Data exports', icon: 'database' },
  { key: 'shift-close', label: 'Shift closes', icon: 'rupee' },
  { key: 'activity', label: 'Activity log', icon: 'activity' },
];

function officeQuery() {
  return new URLSearchParams(window.location.hash.split('?')[1] || '');
}
function officeFilters<T extends Record<string, string>>(defaults: T): T {
  const query = officeQuery();
  return Object.fromEntries(Object.entries(defaults).map(([key, value]) => [key, query.get(key) ?? value])) as T;
}
function replaceOfficeFilters(filters: Record<string, string>) {
  const hash = window.location.hash.split('?')[0];
  window.history.replaceState(window.history.state, '', hash + '?' + new URLSearchParams(filters));
}

type OfficeProps = { user: User; onSignOut: () => void; onUser: (u: User) => void; onCounter?: () => void };
export function AdminApp(props: OfficeProps) {
  const parts = useRoute();
  const places = useLoad(() => api<{rows:Place[]}>('/access/workspaces'), []);
  const rows = places.data?.rows || [];
  const choices = props.user.employee?.role_name==='SUPER_ADMIN' ? [...officeScopes, ...rows] : rows;
  const scoped = parts[0] === 'w';
  const page = (scoped ? parts[2] : parts[0]) || '';
  const query = officeQuery().toString();
  const firstSetup = !!places.data && !rows.length && props.user.employee?.role_name === 'SUPER_ADMIN';
  const place = firstSetup ? officeScopes[0] : scoped ? choices.find(w => w.code === parts[1]) : choices.find(w => String(w.id) === selectedWorkspace()) || rows[0];
  const [ready,setReady] = useState('');
  useEffect(() => {
    if (!place || !places.data) return;
    selectWorkspace(String(place.id));
    setReady(String(place.id));
    if (firstSetup && (parts[1] !== place.code || page !== 'campuses')) window.location.replace(officeLink(place,'campuses'));
    else if (!scoped) window.location.replace(officeLink(place,parts.join('/') + (query ? '?' + query : '')));
  }, [place?.id, place?.code, scoped, page, firstSetup, parts[1], !!places.data]);
  if (!places.data) return places.error ? <ErrorNote error={places.error} retry={places.reload}/> : <Loading/>;
  if (!place) return <section className="ad-card"><h1>{translate("Workspace unavailable")}</h1><a href={officeLink(rows[0] || officeScopes[0])}>{translate("Open office")}</a></section>;
  if (ready !== String(place.id) || !scoped) return <Loading/>;
  return <EmployeeProvider value={props.user.employee}><TableScopeProvider scope={props.user.id+':'+place.id}><Office key={place.id} {...props} place={place} places={rows} page={page} query={query} refresh={places.reload}/></TableScopeProvider></EmployeeProvider>;
}
function Office({user,onSignOut,onUser,onCounter,place,places,page,query,refresh}: OfficeProps & {place:Place; places:Place[]; page:string; query:string; refresh:()=>Promise<void>}) {
  const aggregate = place.id < 0;
  const retail = place.kind === 'RETAIL';
  const {all,can}=useEmployee();
  const grants:Record<string,string>={'':'view',register:'orders',students:'people',complaints:'people',exceptions:'orders',notices:'notices',stats:'reports',reports:'reports','shift-close':'billing',settings:'settings',services:'settings',payments:'settings'};
  const nav = NAV.filter(n=>all || (grants[n.key] && can(grants[n.key]))).filter(n => !aggregate || ['', 'stats','activity','reports','campuses','staff','data','shift-close','services','payments'].includes(n.key))
    .map(n => n.key==='students' ? {...n,label:retail?'Retail B2C · Customers':'Students'} : n);
  const current = nav.find(n => n.key === page) || NAV.find(n=>n.key===page) || nav[0];
  const dirtySettings = useRef(false);
  const permitNavigation = () => !dirtySettings.current || window.confirm(translate("Discard unsaved workspace settings?"));
  const tabs = aggregate ? PORTFOLIO_TABS : PHONE_TABS;
  const pick = (w:Place) => {
    if (!permitNavigation()) return;
    const params = officeQuery().toString();
    window.location.hash = officeLink(w, page + (params ? '?' + params : ''));
  };
  const [orderId, setOrderId] = useState<number | null>(null);
  const [studentId, setStudentId] = useState<number | null>(null);
  const [complaintId, setComplaintId] = useState<number | null>(null);
  const [bump, setBump] = useState(0);
  const [pw, setPw] = useState(false);

  const subpath = useRoute().slice(3).join('/');
  const editorTitle = subpath && (current.key==='services' ? (subpath==='new'?'Add service':subpath==='import'?'Import services':'Edit service')
    : current.key==='payments' ? 'Payment settings' : '');
  useScrollTop(current.key + '/' + subpath);
  const mainKey = `${current.key}/${subpath}:${query}`;
  const changed = () => setBump(b => b + 1);
  const open = { order: setOrderId, student: setStudentId };

  return (
    <>
      <OpsShell {...{nav,current,places,place,pick,user,onSignOut,onCounter,editorTitle,tabs}} version={bump} onPassword={()=>setPw(true)} permit={permitNavigation}>
        <main className="ad-main" key={mainKey}>
          {!nav.some(n=>n.key===current.key) ? <section className="ad-card"><h2>{translate("Pick a campus or workspace")}</h2><ScopePicker places={places} selected={place} change={pick} specific/></section> : <>
          {current.key === '' && <OverviewPage place={place} version={bump} onPassword={() => setPw(true)} />}
          {current.key === 'register' && <Register open={open} retail={retail} version={bump} place={place} />}
          {current.key === 'students' && (retail ? <CustomersList openOrder={setOrderId} showHeading={false} browse/> : <Students open={open} version={bump} />)}
          {current.key === 'complaints' && <Complaints onOpenOrder={setOrderId} />}
          {current.key === 'exceptions' && <Exceptions header={counts=><ExceptionHeader counts={counts}/>} version={bump} openSource={({kind,id}) => {
            if (kind === 'ORDER') setOrderId(id);
            else if (kind === 'STUDENT') setStudentId(id);
            else setComplaintId(id);
          }}/>}
          {current.key === 'notices' && <Notices retail={retail} />}
          {current.key === 'stats' && <Stats place={place} />}
          {current.key === 'reports' && <Reports retail={retail} place={place} />}
          {current.key === 'staff' && <Staff me={user} readOnly={aggregate} places={places} />}
          {current.key === 'services' && <Master subpath={subpath} base={officeLink(place,current.key)} payments={false}/>}
          {current.key === 'payments' && <Master subpath={subpath} base={officeLink(place,current.key)} payments/>}
          {current.key === 'settings' && <Settings today={officeDate(place)} retail={retail} dirtyRef={dirtySettings} />}
          {current.key === 'campuses' && <Campuses onChanged={refresh} actions={buttons=><HeaderContent>{buttons}</HeaderContent>}/>}
          {current.key === 'data' && <DataExports place={place} />}
          {current.key === 'shift-close' && <ShiftCloses place={place} />}
          {current.key === 'activity' && <Activity />}</>}
        </main>
      </OpsShell>
      {complaintId && <ComplaintSheet id={complaintId} close={() => setComplaintId(null)} onChanged={changed}
        onOpenOrder={id => { setComplaintId(null); setOrderId(id); }}/>}
      {orderId && <OrderSheet id={orderId} isAdmin payFirst close={() => setOrderId(null)} onChanged={changed} />}
      {studentId && <StudentSheet id={studentId} isAdmin close={() => setStudentId(null)} onChanged={changed} onOpenOrder={id => { setStudentId(null); setOrderId(id); }} />}
      {pw && <Sheet title={translate("Change password")} onClose={() => setPw(false)} size="sm"><ChangePassword user={user} onDone={u => { onUser(u); setPw(false); }} /></Sheet>}
    </>
  );
}

type Openers = { order: (id: number) => void; student: (id: number) => void };

/* --------------------------------------------------------------- overview */

function OverviewPage({ place, onPassword, version }: { place: Place; onPassword: () => void; version: number }) {
  const {data:o}=useOffice();
  if(!o)return <Loading/>;
  const setupLeft = place.id > 0 && place.kind === 'CAMPUS' ? o.setup.filter(s => !s.done) : [];
  const items: { key: keyof Overview['open']; n: number; text: string; to: string; icon: IconName; tone?: string }[] = [
    { key: 'pending_students', n: o.open.pending_students, text: translate('{count} waiting for approval', { count: plural(o.open.pending_students, 'student') }), to: 'students?status=PENDING', icon: 'card' },
    { key: 'late', n: o.open.late, text: translate('{count} past the promised time', { count: plural(o.open.late, 'order') }), to: 'register?status=LATE&from=', icon: 'clock', tone: 'bad' },
    { key: 'uncollected', n: o.open.uncollected, text: translate('{count} ready for over 3 days, not collected', { count: plural(o.open.uncollected, 'order') }), to: 'register?status=AGED_READY&from=', icon: 'shirt' },
    { key: 'complaints', n: o.open.complaints, text: translate('{count} open', { count: plural(o.open.complaints, 'complaint') }), to: 'complaints', icon: 'help', tone: 'bad' },
    { key: 'disputed', n: o.open.disputed ?? 0, text: translate('{count} disputed', { count: plural(o.open.disputed ?? 0, 'drop-off') }), to: 'register?status=DISPUTED&from=', icon: 'alert', tone: 'bad' },
    { key: 'unsigned', n: o.open.unsigned ?? 0, text: translate('{count} awaiting confirmation for over 12 hours', { count: plural(o.open.unsigned ?? 0, 'drop-off') }), to: 'register?status=AGED_UNSIGNED&from=', icon: 'edit' },
    { key: 'dues', n: o.open.dues, text: translate('{amount} still to be collected', { amount: rupees(o.open.dues) }), to: 'register?payment=DUE&from=', icon: 'rupee' },
  ];
  const attention = items.filter(a => a.n > 0);

  return (
    <>
    {place.id>0 && <OpsDashboard o={o} place={place}/>}
    <details className="ops-extra" open={place.id<0}><summary>{place.id<0?'All locations':'More activity & setup'}{setupLeft.length>0 && ' · '+setupLeft.length+' setup steps left'}</summary>
    <div className="ad-overview">
      <div className="ad-grid office-today">
        <section className="ad-card">
          <h2>{translate("Needs attention")}</h2>
          {attention.length ? <ul className="attention">
            {attention.map(a => <li key={a.key} className={a.tone}>
              {place.id > 0 ? <a href={officeLink(place, a.to)}><Icon name={a.icon} size={18} />{a.text}<Icon name="next" size={16} /></a> :
                <details>
                  <summary>{a.text}</summary>
                  {(o.attentionByWorkspace ?? []).map(w => {
                    const count = w.open[a.key] ?? 0;
                    return count > 0 && <a key={w.code} href={`#/w/${w.code}/${a.to}`}>
                      <span>{w.name}</span><b>{a.key === 'dues' ? rupees(count) : count}</b>
                    </a>;
                  })}
                </details>}
            </li>)}
          </ul> : <p className="muted">{translate("All clear. Nothing late, nothing waiting.")}</p>}
        </section>
        <section className="ad-card report-block">
          <h2>{translate("Counter activity")}</h2>
          <Row k="Received today" v={`${plural(o.today.orders, 'order')} · ${kg(o.today.kg)}`} />
          <Row k="Ready now" v={plural(o.open.ready, 'order')} />
          <Row k="Handed over today" v={plural(o.today.delivered, 'order')} />
          <Row k="In progress now" v={plural(o.open.in_progress, 'order')} />
        </section>
      </div>
      {setupLeft.length > 0 && (
        <section className="ad-card setup">
          <h2>{translate("Finish setting up")}</h2>
          <ul>{o.setup.map(s => <li key={s.key} className={s.done ? 'done' : ''}><Icon name={s.done ? 'check' : 'clock'} size={18} /><a href={officeLink(place, s.key === 'hostels' ? 'settings?section=students' : s.key === 'rules' ? 'settings?section=orders' : s.key === 'staff' ? 'staff' : '')} onClick={e => { if (s.key === 'password') { e.preventDefault(); onPassword(); } }}>{translate(s.label)}</a></li>)}</ul>
        </section>
      )}

      <section className="ad-card chart-card"><OrdersTrend /></section>

      <div className="ad-grid">
        <section className="ad-card">
          <h2>{translate("This month")}</h2>
          <dl className="month-facts">
            <div><dt>{translate("Orders")}</dt><dd>{o.month.orders}</dd></div>
            <div><dt>{translate("Washed")}</dt><dd>{kg(o.month.kg)}</dd></div>
            <div><dt>{place.kind==='RETAIL'?translate("Customers served"):translate("People served")}</dt><dd>{o.month.students}<small>{" "}{translate("of")}{" "}{o.totals.students}</small></dd></div>
            <div><dt>{translate("Paid on these orders")}</dt><dd>{rupees(o.month.revenue)}</dd></div>
          </dl>
          {place.kind !== 'RETAIL' && o.hostels.length > 0 && (
            <HostelBreakdown hostels={o.hostels} />
          )}
        </section>
        <section className="ad-card">
          <h2>{translate("Recent activity")}</h2>
          <ul className="recent">
            {o.recent.map((r, i) => <li key={i}><span><b>{r.actor_name ?? translate("System")}</b> {actionText(r.action)} {r.entity_id ?? ''}</span><small>{ago(r.created_at)}</small></li>)}
          </ul>
          <a className="more-link" href={officeLink(place,'activity')}>{translate("Full activity log")}</a>
        </section>
      </div>
    </div></details></>
  );
}

function HostelBreakdown({ hostels }: { hostels: Overview['hostels'] }) {
  const maxOrders = Math.max(1, ...hostels.map(hostel => hostel.orders));
  return <AdminTable selectable={false} className="hostel-bars" detailTitle="Hostel volume" caption={translate("By hostel")} headers={<>
      <th colSpan={2}>{translate("Hostel")}</th>
      <th scope="col" className="num">{translate("Orders")}</th>
      <th scope="col" className="num">{translate("Kg")}</th>
    </>}>
      {hostels.map(hostel => <tr key={hostel.name}>
        <th scope="row">{hostel.name}</th>
        <td className="hostel-bar" aria-hidden="true"><span className="hbar" style={{ width: `${hostel.orders / maxOrders * 100}%` }} /></td>
        <td className="num">{plural(hostel.orders, 'order')}</td>
        <td className="num muted">{kg(hostel.kg)}</td>
      </tr>)}
  </AdminTable>;
}

/** Single-series bar chart. One hue; the title names the series; hover or focus a bar for its numbers. */
type By = 'day' | 'week' | 'month';
const BY_TITLE: Record<By, string> = { day: 'Orders per day, last 14 days', week: 'Orders per week, last 12 weeks', month: 'Orders per month, last 12 months' };

/** The orders chart on the overview: daily, weekly or monthly. */
function OrdersTrend() {
  const [by, setBy] = useState<By>('day');
  const t = useLoad(() => api<{ rows: { key: string; orders: number; kg: number }[] }>(`/admin/trend?by=${by}`), [by], { every: 120_000 });
  return (
    <>
      <div className="row-between chart-head">
        <h2>{translate(BY_TITLE[by])}</h2>
        <Segmented label={translate("Show")} value={by} onChange={setBy} options={[{ value: 'day', label: 'Daily' }, { value: 'week', label: 'Weekly' }, { value: 'month', label: 'Monthly' }]} />
      </div>
      {t.data ? <DayBars days={t.data.rows.map(r => ({ day: r.key, orders: r.orders, kg: r.kg }))} by={by} /> : t.error ? <ErrorNote error={t.error} retry={t.reload} /> : <Loading />}
    </>
  );
}

/** Label for a chart bucket: "24 Nov", "w/c 18 Nov", "Nov 26". */
function bucketLabel(key: string, by: By, short = false) {
  if (by === 'month') { const d = new Date(`${key}-01T12:00:00`); return d.toLocaleDateString(uiLocale(), { month: 'short', year: short ? '2-digit' : 'numeric' }); }
  const d = new Date(`${key}T12:00:00`);
  const t = d.toLocaleDateString(uiLocale(), { day: 'numeric', month: 'short' });
  return by === 'week' && !short ? `Week of ${t}` : t;
}

function DayBars({ days, by = 'day', unit = 'order' }: { days: Overview['days']; by?: By; unit?: 'order' | 'complaint' }) {
  const [hover, setHover] = useState<number | null>(null);
  // Draw at the real pixel width so tick text stays readable on phones.
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(560);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(260, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const max = Math.max(4, ...days.map(d => d.orders));
  const nice = Math.ceil(max / 4) * 4;
  const H = 180, pad = { l: 28, r: 8, t: 10, b: 26 };
  const bw = (W - pad.l - pad.r) / days.length;
  const every = bw < 26 ? 3 : bw < 44 ? 2 : 1;
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / nice);
  const label = (d: string) => bucketLabel(d, by, true);
  const wk = (d: string) => (by === 'day' ? new Date(`${d}T12:00:00`).toLocaleDateString(uiLocale(), { weekday: 'short' }) : '');
  const h = hover !== null ? days[hover] : null;
  return (
    <div className="daybars" ref={box}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={translate("Orders per day. {value1}", { value1: days.map(d => `${label(d.day)}: ${d.orders}`).join(', ') })}>
        {[0, nice / 2, nice].map(t => <g key={t}><line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} className="grid" /><text x={pad.l - 6} y={y(t) + 4} className="tick" textAnchor="end">{t}</text></g>)}
        {days.map((d, i) => {
          const x = pad.l + i * bw + 2;
          const top = y(d.orders);
          const hgt = H - pad.b - top;
          const r = Math.min(4, hgt / 2, (bw - 4) / 2);
          return (
            <g key={d.day} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} tabIndex={0} className="bar-hit">
              <rect x={pad.l + i * bw} y={pad.t} width={bw} height={H - pad.t - pad.b} fill="transparent" />
              {d.orders > 0 && <path className={`bar${hover === i ? ' on' : ''}`} d={`M${x},${H - pad.b} V${top + r} Q${x},${top} ${x + r},${top} H${x + bw - 4 - r} Q${x + bw - 4},${top} ${x + bw - 4},${top + r} V${H - pad.b} Z`} />}
              {(days.length - 1 - i) % every === 0 && <text x={pad.l + i * bw + bw / 2} y={H - 8} className="tick" textAnchor="middle">{i === days.length - 1 ? (by === 'day' ? translate("Today") : by === 'week' ? translate("This week") : translate("This month")) : label(d.day)}</text>}
            </g>
          );
        })}
        <line x1={pad.l} x2={W - pad.r} y1={H - pad.b} y2={H - pad.b} className="base" />
      </svg>
      <p className="daybars-tip" aria-live="polite">{h ? <><b>{by === 'day' ? `${wk(h.day)} ${label(h.day)}` : bucketLabel(h.day, by)}</b>: {plural(h.orders, unit)}{unit === 'order' ? `, ${kg(h.kg)}` : ''}</> : <>{translate("Total")}{" "}{plural(days.reduce((a, d) => a + d.orders, 0), unit)}{unit === 'order' ? `, ${kg(days.reduce((a, d) => a + d.kg, 0))}` : ''}{translate(". Tap or hover a bar for details.")}</>}</p>
    </div>
  );
}

/** Register column: did the student confirm the drop-off (in) and the collection (out)? */
function AckMarks({ o }: { o: Order }) {
  const mark = (label: string, ack?: string | null, show = true) => {
    if (!show) return null;
    const tone = ack && ['CODE', 'COUNTER', 'SIGNATURE', 'PHONE'].includes(ack) ? 'ok' : ack === 'DISPUTED' ? 'bad' : ack === 'OVERRIDE' ? 'warn' : 'wait';
    const title = `${label}: ${ack === 'CODE' ? 'student gave the code' : ack === 'COUNTER' ? 'walk-in, at the counter' : ack === 'SIGNATURE' ? 'signed at the counter' : ack === 'PHONE' ? 'confirmed on phone' : ack === 'DISPUTED' ? 'disputed' : ack === 'OVERRIDE' ? 'admin override' : 'not confirmed'}`;
    return <span className={`ack-mark ${tone}`} title={title} aria-label={title}>{label} {tone === 'ok' ? '✓' : tone === 'wait' ? '–' : '!'}</span>;
  };
  if (o.status === 'CANCELLED') return <span className="muted">–</span>;
  return <span className="ack-marks">{mark('In', o.dropoff_ack)}{mark('Out', o.pickup_ack, o.status === 'DELIVERED')}</span>;
}

export function actionText(a: string) {
  return ({
    STUDENT_INVITE_SENT: 'emailed a registration invitation to',
    SHIFT_CLOSE_SUBMITTED: 'submitted shift', SHIFT_CLOSE_ACCEPTED: 'accepted shift', SHIFT_CLOSE_RETURNED: 'returned shift',
    EXCEPTION_FOLLOW_UP_UPDATED: 'updated exception follow-up',
    ORDER_CREATED: 'took order', ORDER_STATUS: 'updated', ORDER_DELIVERED: 'handed over', ORDER_CANCELLED: 'cancelled', ORDER_DELETED: 'deleted', ORDER_CORRECTED: 'corrected',
    DROPOFF_SIGNED: 'drop-off confirmed by student:', DROPOFF_DISPUTED: 'student disputes drop-off of', PICKUP_SIGNED: 'collection confirmed by student:',
    PICKUP_DISPUTED: 'student disputes collection of', PICKUP_OVERRIDE: 'handed over without the student’s confirmation:', DROPOFF_OVERRIDE: 'counted as received without the student’s code:',
    PAYMENT_RECORDED: 'recorded payment for', PAYMENT_WAIVED: 'waived payment for', STUDENT_SIGNUP: 'registered as', STUDENT_APPROVED: 'approved', STUDENT_REJECTED: 'rejected',
    STUDENT_EDITED: 'edited student', STUDENT_SUSPENDED: 'put on hold', STUDENT_REACTIVATED: 'reactivated', STUDENT_RESUBMITTED: 'resubmitted details for', PROFILE_UPDATED: 'updated profile',
    PASSWORD_RESET: 'reset password for', PASSWORD_CHANGED: 'changed password', SETTINGS_CHANGED: 'changed rules', HOSTEL_ADDED: 'added hostel', HOSTEL_UPDATED: 'updated hostel',
    LAUNDRY_OFFICE_CREATED: 'added laundry office', LAUNDRY_OFFICE_UPDATED: 'updated laundry office',
    STAFF_CREATED: 'created staff', STAFF_DEACTIVATED: 'switched off', STAFF_REACTIVATED: 'switched on', STAFF_UPDATED: 'updated staff', ANNOUNCEMENT_POSTED: 'posted notice',
    ANNOUNCEMENT_REMOVED: 'removed notice', COMPLAINT_RAISED: 'raised complaint', COMPLAINT_UPDATED: 'replied to complaint', EXPORTED: 'exported register', BACKUP_DOWNLOADED: 'downloaded backup', DEMO_SEEDED: 'loaded demo data',
    ROOM_CHANGE_REQUESTED: 'asked to change room:', ROOM_CHANGE_APPROVED: 'approved room change for', ROOM_CHANGE_REJECTED: 'turned down room change for', WALKIN_ADDED: 'served walk-in',
    PHOTO_ADDED: 'added own photo:', PHOTO_SET: 'took photo of', PHOTO_REMOVED: 'removed photo of', EMAIL_ADDED: 'added email:', ORDER_CARD: 'changed basket card of',
    STUDENT_LEFT: 'removed (left hostel):', STUDENT_RESTORED: 'put back on the list:', STUDENT_DELETED: 'permanently deleted student profile', SERVICE_DELETED: 'deleted service:', AUTO_STATUS: 'moved orders automatically:', PASSWORD_RESET_BY_EMAIL: 'reset password by email code:',
    SERVICE_ADDED: 'added service', SERVICE_UPDATED: 'changed service', PLAN_DATES_SET: 'set hostel plan dates', STUDENTS_IMPORTED: 'imported students', STAFF_IMPORTED: 'imported staff', STUDENT_CLAIMED: 'set up imported account',
  } as Record<string, string>)[a] ?? a.toLowerCase().replace(/_/g, ' ');
}

/* --------------------------------------------------------------- register */

const officeDate = (place: Place) => new Intl.DateTimeFormat('en-CA', { timeZone: place.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const REGISTER_MIN_WIDTHS: Record<string, number> = {
  order: 126, card: 90, promised: 126, person: 148, 'student-id': 145, mobile: 142, room: 80, hostel: 95,
  service: 145, clothes: 72, kg: 55, status: 112, payment: 108, 'handed-over': 130, cooldown: 110, confirmation: 115,
};
const REGISTER_COLUMN_KEYS = Object.keys(REGISTER_MIN_WIDTHS);

const formatTableDate=(value?:string|null)=>value?when(value):'–';
const ORDER_EXTRA_COLUMNS:{key:string;label:string;value:(o:Order)=>ReactNode;numeric?:boolean;campus?:boolean;people?:boolean;retail?:boolean}[]=[
  {key:'mobile',label:'Mobile phone',value:o=>o.mobile,campus:true},
  {key:'account-type',label:'Customer type',value:o=>o.account_tag},
  {key:'customer-email',label:'Email',value:o=>o.customer_email,people:true},
  {key:'customer-address',label:'Customer address',value:o=>o.customer_address,retail:true,people:true},
  {key:'office',label:'Laundry office',value:o=>o.laundry_office_name},
  {key:'received',label:'Received',value:o=>formatTableDate(o.received_at)},
  {key:'ready',label:'Ready since',value:o=>formatTableDate(o.ready_at)},
  {key:'received-by',label:'Received by',value:o=>o.received_by_name},
  {key:'delivered-by',label:'Handed over by',value:o=>o.delivered_by_name},
  {key:'amount',label:'Bill total',value:o=>rupees(o.amount),numeric:true},
  {key:'subtotal',label:'Subtotal',value:o=>rupees(o.subtotal??o.amount),numeric:true},
  {key:'gst',label:'GST',value:o=>rupees(o.gst_amount??0),numeric:true},
  {key:'express',label:'Express fee',value:o=>rupees(o.express_fee??0),numeric:true},
  {key:'paid',label:'Paid at',value:o=>formatTableDate(o.paid_at)},
  {key:'method',label:'Payment method',value:o=>o.paid_method},
  {key:'reference',label:'Payment reference',value:o=>o.paid_ref},
  {key:'returned',label:'Pieces returned',value:o=>o.returned_count,numeric:true},
  {key:'notes',label:'Order notes',value:o=>o.note},
  {key:'cancel-reason',label:'Cancellation reason',value:o=>o.cancel_reason},
  {key:'unit',label:'Pricing unit',value:o=>o.unit},
  {key:'rate',label:'Rate',value:o=>o.rate==null?null:rupees(o.rate),numeric:true},
  {key:'price-notes',label:'Pricing notes',value:o=>o.charge_note},
  {key:'dropoff-check',label:'Drop-off confirmation',value:o=>o.dropoff_ack},
  {key:'pickup-check',label:'Pickup confirmation',value:o=>o.pickup_ack},
  {key:'within-kg',label:'Kg covered by plan',value:o=>o.within_kg,numeric:true,campus:true},
  {key:'extra-kg',label:'Extra kg',value:o=>o.extra_kg,numeric:true,campus:true},
];

function Register({ open, retail, version, place }: { open: Openers; retail:boolean; version:number; place: Place }) {
  const defaults = { q: '', account_tag:'', customerType: '', from: officeDate(place).slice(0, 7) + '-01', to: '', status: '', hostel: '', payment: '' };
  const tableView=useTableView('orders');
  const [f, setF] = useState(() => officeFilters({...defaults,...tableView.view.scope}));
  const [customizing,setCustomizing]=useState(false);
  const {data:overview}=useOffice();
  const {can}=useEmployee();
  const extras=ORDER_EXTRA_COLUMNS.filter(c=>(!c.campus||!retail)&&(!c.retail||retail)&&(!c.people||can('people')));
  const [expanded, setExpanded] = useState(false);
  const update = (next: typeof f) => { setF(next); replaceOfficeFilters(next); };
  const active = Object.entries(f).filter(([key, value]) => key !== 'q' && value).length;
  const hostels = useLoad(() => api<{ hostels: Hostel[] }>('/public/info'), []);
  const filters = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const dataQuery=[filters,tableView.query&&'columns='+encodeURIComponent(tableView.query)].filter(Boolean).join('&');
  const grid = useGrid('register', [dataQuery], {}, [...REGISTER_COLUMN_KEYS,...extras.map(c=>c.key)]);
  const qs = `${dataQuery}${dataQuery ? '&' : ''}limit=${grid.size}&offset=${grid.offset}`;
  const list = useLoad(() => api<{ rows: Order[]; total: number }>(`/ops/orders?${qs}`), [qs,version], { every: 60_000 });
  const { busy, run } = useAction();
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => update({ ...f, [k]: e.target.value });
  const exportXlsx = () => run(() => download(`/admin/export?${dataQuery}`, 'everjoy-register.xlsx'), translate("Excel file downloaded"));
  const exportCsv = () => run(() => download('/admin/export?format=csv&'+dataQuery,'everjoy-register.csv'),'CSV downloaded');
  const column = (key: string, label: string, numeric = false, optional=false) => (
    <th key={key} scope="col" data-column={key} data-optional={optional||undefined} style={{ minWidth: REGISTER_MIN_WIDTHS[key] }} className={numeric ? 'num' : undefined}>
      {translate(label)}
    </th>
  );
  return (
    <div className="stack office-orders">
      <HeaderContent>
        {can('reports') && <Button icon="download" busy={busy} onClick={exportCsv}>Export CSV</Button>}
      </HeaderContent>
      <HeaderContent info>
        <Fact title="Records">{list.data?plural(list.data.total,'order'):'…'}</Fact>
        <Fact title="Period">{f.from||'All dates'}{f.to && ' – '+f.to}</Fact>
        {overview?.ops?.twoSided && <Fact title="Security"><b className="ops-online">2-Sided Codes Enforced</b></Fact>}
      </HeaderContent>
      <div className="ad-card stack ops-filters">
        <div className="ops-options">
          {Object.entries({'':'All Orders',READY:'Ready for Pickup',COOLDOWN:'Cooldown Overrides',PAID_UPI:'Paid UPI'}).filter(([k])=>!retail||k!=='COOLDOWN').map(([status,label])=>
            <button key={status} aria-pressed={status===f.status&&!f.payment} onClick={()=>update({...f,status,payment:''})}>{label}</button>)}
        </div>
      <div className="filters order-search">
        <input className="grow" type="search" maxLength={200} value={f.q} onChange={set('q')} placeholder={retail ? translate("Search order, name or mobile") : translate("Search order, student, ID, room or mobile")} aria-label={translate("Search orders")} />
        <Button onClick={()=>setCustomizing(true)} icon="sliders">Customize table</Button>
        <Button onClick={() => setExpanded(v => !v)} aria-expanded={expanded}>{translate("Order filters")}{active ? ` (${active})` : ''}</Button>
      </div>
      </div>
      {expanded && <SavedViews page="register" place={place} filters={f} today={officeDate(place)}
        apply={fields => update({ ...defaults, from:'', ...fields })}/>}
      {(f.payment || !['','READY','COOLDOWN','PAID_UPI'].includes(f.status)) && <div className="order-queue">
        <b>{({ AGED_READY: 'Ready over 3 days', AGED_UNSIGNED: 'Unconfirmed over 12 hours', LATE: 'Past promised time', DISPUTED: 'Disputed drop-off', UNCONFIRMED: 'Awaiting confirmation', OPEN: 'In progress' } as Record<string, string>)[f.status] || f.status.toLowerCase().replaceAll('_', ' ')}{f.payment && `${f.status ? ' · ' : ''}${f.payment === 'DUE' ? 'Payment due' : f.payment.toLowerCase()}`}</b>
        <button className="link-btn" onClick={() => update({ ...f, status: '', payment: '' })}>{translate("Clear queue")}</button>
      </div>}
      {expanded && <div className="filters order-filter-panel">
        <label>{translate("From")}{" "}<input type="date" value={f.from} onChange={set('from')} /></label>
        <label>{translate("To")}{" "}<input type="date" value={f.to} onChange={set('to')} /></label>
        <select value={f.status} onChange={set('status')} aria-label={translate("Status")}>
          <option value="">{translate("Any status")}</option><option value="OPEN">{translate("In progress")}</option><option value="LATE">{translate("Late")}</option>
          <option value="UNCONFIRMED">{translate("Awaiting confirmation")}</option><option value="AGED_UNSIGNED">{translate("Unconfirmed over 12 hours")}</option><option value="DISPUTED">{translate("Disputed drop-off")}</option><option value="COOLDOWN">Cooldown Overrides</option><option value="PAID_UPI">Paid UPI</option><option value="AGED_READY">{translate("Ready over 3 days")}</option>
          <option value="RECEIVED">{translate("Received")}</option><option value="WASHING">{translate("Washing")}</option><option value="READY">{translate("Ready")}</option><option value="DELIVERED">{translate("Handed over")}</option><option value="CANCELLED">{translate("Cancelled")}</option>
        </select>
        {!retail && <select value={f.hostel} onChange={set('hostel')} aria-label={translate("Hostel")}>
          <option value="">{translate("All hostels")}</option>{hostels.data?.hostels.map(h => <option key={h.id}>{h.name}</option>)}
        </select>}
        {retail && <select aria-label="Retail B2C" value={f.account_tag} onChange={set('account_tag')}><option value="">Retail B2C</option><option value="retail">Registered (App Users)</option><option value="walk_in">Unregistered (Walk-In Customers)</option></select>}
        {!retail && <select value={f.customerType} onChange={set('customerType')} aria-label={translate("Customer type")}>
          <option value="">{translate("Any customer type")}</option><option value="STUDENT">{translate("Student")}</option><option value="NON_STUDENT">{translate("Non-student")}</option>
        </select>}
        <select value={f.payment} onChange={set('payment')} aria-label={translate("Payment")}>
          <option value="">{translate("Any payment")}</option><option value="DUE">{translate("Due")}</option><option value="PAID">{translate("Paid")}</option><option value="WAIVED">{translate("Waived")}</option><option value="NONE">{translate("No charge")}</option>
        </select>
        <Button onClick={() => update({ ...defaults, from: '' })}>{translate("Clear filters")}</Button>
        {can('reports') && <Button icon="download" busy={busy} onClick={exportXlsx}>Export Excel</Button>}
      </div>}
      {list.error ? <ErrorNote error={list.error} retry={list.reload} /> : !list.data ? <Loading /> : (
          <GridFrame grid={grid} total={list.data.total} shown={list.data.rows.length} minWidths={REGISTER_MIN_WIDTHS} scrollLabel={translate("Orders")}>
            <AdminTable className="ledger fit order-ledger" key={dataQuery} tableView={tableView} serverColumns
              customize={{open:customizing,close:()=>setCustomizing(false),scope:Object.fromEntries(Object.entries(f).filter(([key])=>key!=='q')),
                scopeFields:{from:'From date',to:'To date'},applyScope:scope=>update({...f,...scope}),resetScope:()=>update(defaults)}} total={list.data.total} offset={grid.offset} loading={list.loading} headers={<>
                {column('order', 'Order')}{column('card', 'Card')}{column('promised', 'Promised by')}{column('person', 'Name')}
                {retail ? column('mobile', 'Mobile phone') : <>
                  {column('student-id', 'ID card no.')}{column('room', 'Room no.')}{column('hostel', 'Hostel no.')}
                </>}
                {column('service', 'Service')}{column('clothes', 'Clothes', true)}{column('kg', 'Kg', true)}
                {column('status', 'Status')}{column('payment', 'Payment')}{column('handed-over', 'Handed over')}
                {!retail && column('cooldown', 'Cooldown')}{column('confirmation', 'Confirmation')}
                {extras.map(c=>column(c.key,c.label,c.numeric,true))}
              </>}>
                {list.data.rows.map(o => (
                  <tr key={o.id} onClick={() => open.order(o.id)}>
                    <td className="ord">{o.order_no}</td>
                    <td>{o.tag_no ? <span className="card-no">{o.basket_cards || o.tag_no}</span> : <span className="muted">–</span>}</td>
                    <td>{when(o.expected_at)}</td>
                    <td><b title={o.student_name}>{o.student_name}</b></td>
                    <td>{retail ? o.mobile || <span className="muted">–</span>
                      : o.id_card_no ? <span className="ord" title={o.id_card_no}>{o.id_card_no}</span> : <span className="muted">–</span>}</td>
                    {!retail && <><td>{o.room_no || <span className="muted">–</span>}</td><td>{o.hostel_name || <span className="muted">–</span>}</td></>}
                    <td>{o.service_name || translate("Wash & fold")}</td>
                    <td className="num">{o.clothes_count}{o.returned_count != null && o.returned_count !== o.clothes_count && <small className="bad">{o.returned_count}{" "}{translate("back")}</small>}</td>
                    <td className="num">{Number(o.weight_kg).toFixed(1)}</td>
                    <td><StatusPill status={o.status} delivery={o.delivery_state} late={o.late} awaiting={isAwaiting(o)} /></td>
                    <td>{o.amount > 0 ? <PayPill o={o} /> : <span className="muted">–</span>}</td>
                    <td>{o.delivered_at ? when(o.delivered_at) : <span className="muted">–</span>}</td>
                    {!retail && <td>{o.cooldown_override_until ? <span className="pill acc-suspended">{translate("Taken during cooldown")}</span> : <span className="muted">–</span>}</td>}
                    <td><AckMarks o={o} /></td>
                    {extras.map(c=><td key={c.key} className={c.numeric?'num':undefined}>{c.value(o)??'–'}</td>)}
                  </tr>
                ))}
              </AdminTable>
          </GridFrame>
      )}
    </div>
  );
}

/* ------------------------------------------------------------- complaints */

const COMPLAINT_STATUS: Record<string, { label: string; cls: string }> = {
  OPEN: { label: 'New', cls: 'cs-open' }, IN_PROGRESS: { label: 'Checking', cls: 'cs-in_progress' }, RESOLVED: { label: 'Resolved', cls: 'cs-resolved' },
};

/** Every complaint as a register: search, filters, and the same table tools as the Register. */
function Complaints({ onOpenOrder }: { onOpenOrder: (id: number) => void }) {
  const [f, setF] = useState({ q: '', status: 'OPEN', category: '' });
  const [openId, setOpenId] = useState<number | null>(null);
  const filters = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const tableView=useTableView('complaints');
  const dataQuery=[filters,tableView.query&&'columns='+encodeURIComponent(tableView.query)].filter(Boolean).join('&');
  const grid = useGrid('complaints', [dataQuery]);
  const qs = `${dataQuery}${dataQuery ? '&' : ''}limit=${grid.size}&offset=${grid.offset}`;
  const list = useLoad(() => api<{ rows: Complaint[]; total: number; categories: string[] }>(`/ops/complaints?${qs}`), [qs], { every: 60_000 });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <div className="stack">
      <div className="filters">
        <input className="grow" value={f.q} onChange={set('q')} placeholder={translate("Search name, ID card, room, order no. or complaint")} aria-label={translate("Search complaints")} />
        <select value={f.status} onChange={set('status')} aria-label={translate("Status")}>
          <option value="OPEN">{translate("Open (new and checking)")}</option><option value="NEW">{translate("New")}</option><option value="IN_PROGRESS">{translate("Checking")}</option><option value="RESOLVED">{translate("Resolved")}</option><option value="">{translate("All")}</option>
        </select>
        <select value={f.category} onChange={set('category')} aria-label={translate("Type")}>
          <option value="">{translate("Any type")}</option>{list.data?.categories.map(c => <option key={c} value={c}>{translate(c)}</option>)}
        </select>
      </div>
      {!list.data ? (list.error ? <ErrorNote error={list.error} retry={list.reload} /> : <Loading />) : (
        <GridFrame grid={grid} total={list.data.total} shown={list.data.rows.length} scrollLabel={translate("Complaints")}>
          <AdminTable className="ledger fit" key={dataQuery} tableView={tableView} serverColumns total={list.data.total} offset={grid.offset} loading={list.loading} headers={<><th>{translate("Raised")}</th><th>{translate("Student")}</th><th>{translate("Hostel, room")}</th><th>{translate("Order")}</th><th>{translate("Type")}</th><th>{translate("Complaint")}</th><th>{translate("Status")}</th><th>{translate("Last reply")}</th><th>{translate("Updated")}</th></>}>
              {list.data.rows.map(c => (
                <tr key={c.id} onClick={() => setOpenId(c.id)}>
                  <td className="nowrap">{when(c.created_at)}</td>
                  <td><b>{c.student_name}</b><small>{c.id_card_no}</small></td>
                  <td>{c.hostel_name}<small>{translate("Room")}{" "}{c.room_no}</small></td>
                  <td className="ord">{c.order_no ?? <span className="muted">–</span>}</td>
                  <td>{translate(c.category)}</td>
                  <td className="detail"><span className="table-brief">{c.description}</span>{c.photo ? <small>{translate("Photo attached")}</small> : null}</td>
                  <td><span className={`pill ${COMPLAINT_STATUS[c.status]?.cls ?? ''}`}>{translate(COMPLAINT_STATUS[c.status]?.label ?? c.status)}</span></td>
                  <td className="detail"><span className="table-brief">{c.last_message ?? translate("No reply yet")}</span></td>
                  <td>{ago(c.updated_at)}</td>
                </tr>
              ))}
            </AdminTable>
        </GridFrame>
      )}
      {openId && <ComplaintSheet id={openId} close={() => setOpenId(null)} onChanged={() => void list.reload()} onOpenOrder={id => { setOpenId(null); onOpenOrder(id); }} />}
    </div>
  );
}

/* --------------------------------------------------------------- students */

const STUDENT_COLUMNS = [
  { key: 'name', label: 'Name' },
  { key: 'card', label: 'ID card no.' },
  { key: 'mobile', label: 'Mobile phone' },
  { key: 'joined', label: 'Joined date' },
  { key: 'room', label: 'Room no.' },
  { key: 'hostel', label: 'Hostel' },
  { key: 'account-created', label: 'Account created date' },
  { key: 'plan', label: 'Hostel plan' },
  { key: 'month', label: 'This month', numeric: true },
  { key: 'open', label: 'In progress', numeric: true },
  { key: 'status', label: 'Status' },
  { key: 'actions', label: 'Actions' },
];
const STUDENT_COLUMN_KEYS = ['select', ...STUDENT_COLUMNS.map(column => column.key)];
const STUDENT_MIN_WIDTHS: Record<string, number> = {
  select: 48, name: 148, card: 145, mobile: 142, joined: 118, room: 80, hostel: 95,
  'account-created': 122, plan: 150, month: 93, open: 100, status: 202, actions: 260,
};
const canIssueCode = (s: Student) => !!s.claimable && !s.claimed_at && !s.left_at && !!s.active && s.status === 'ACTIVE';

const STUDENT_EXTRA_COLUMNS:{key:string;label:string;value:(s:Student)=>ReactNode}[]=[
  {key:'email',label:'University email',value:s=>s.email},
  {key:'email-verified',label:'Email verified at',value:s=>formatTableDate(s.email_verified_at)},
  {key:'plan-start',label:'Plan starts',value:s=>s.valid_from},
  {key:'plan-end',label:'Plan ends',value:s=>s.valid_until},
  {key:'month-kg',label:'Kg this month',value:s=>kg(s.month_kg??0)},
  {key:'pending-room',label:'Requested room',value:s=>s.pending_room_no},
  {key:'pending-hostel',label:'Requested hostel',value:s=>s.pending_hostel_name},
  {key:'photo-review',label:'Photo review',value:s=>s.photo_review},
  {key:'review-note',label:'Review note',value:s=>s.review_note},
  {key:'left-at',label:'Left hostel at',value:s=>formatTableDate(s.left_at)},
];

function Students({ open, version }: { open: Openers; version: number }) {
  const [f, setF] = useState(() => officeFilters({ q: '', status: '', hostelId: '', plan: '' }));
  const [sheet, setSheet] = useState<'import' | 'plan' | 'selected-plan' | 'add' | null>(null);
  const [codes, setCodes] = useState<ClaimCode[] | null>(null);
  const [codeStudent, setCodeStudent] = useState<Student | null>(null);
  const [emailIds, setEmailIds] = useState<number[] | null>(null);
  const [mailing, setMailing] = useState(false);
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [eligible, setEligible] = useState<Set<number>>(new Set());
  const [deleteIds, setDeleteIds] = useState<number[] | null>(null);
  const [temp, setTemp] = useState<{ name: string; pass: string } | null>(null);
  const hostels = useLoad(() => api<{ hostels: Hostel[] }>('/public/info'), []);
  const filters = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const tableView=useTableView('students');
  const dataQuery=[filters,tableView.query&&'columns='+encodeURIComponent(tableView.query)].filter(Boolean).join('&');
  const grid = useGrid('students', [dataQuery], { height:'compact' }, [...STUDENT_COLUMN_KEYS,...STUDENT_EXTRA_COLUMNS.map(c=>c.key)]);
  const qs = `${dataQuery}${dataQuery ? '&' : ''}limit=${grid.size}&offset=${grid.offset}`;
  const list = useLoad(async () => ({ ...await api<{ rows: Student[]; total: number }>(`/ops/students?${qs}`), qs }), [qs,version]);
  const { busy, run } = useAction();
  const today = todayKey();
  const leftView = f.status === 'LEFT';
  const selectionScope = dataQuery;
  const latestScope = useRef(selectionScope);
  latestScope.current = selectionScope;
  const clearSelection = () => { setSel(new Set()); setEligible(new Set()); };
  useEffect(clearSelection, [selectionScope]);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => {
    clearSelection();
    setF({ ...f, [k]: e.target.value });
  };
  const label: Record<string, string> = { ACTIVE: 'Approved', PENDING: 'Waiting', REJECTED: 'Rejected', SUSPENDED: 'On hold' };
  const {data:overview}=useOffice();
  const current = list.data?.qs === qs ? list.data : undefined;
  const rows = current?.rows ?? [];
  const allOn = rows.length > 0 && rows.every(r => sel.has(r.id));
  const toggle = (ids: number[], on: boolean) => {
    setSel(selected => {
      const next = new Set(selected);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
    setEligible(selected => {
      const next = new Set(selected);
      const available = new Set(rows.filter(canIssueCode).map(row => row.id));
      for (const id of ids) {
        if (on && available.has(id)) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };
  const selectAllMatching = async () => {
    const selection = new URLSearchParams(dataQuery);
    selection.set('selection', 'MATCHING');
    const selected = await run(() => api<{ ids: number[]; eligibleIds?: number[] }>(`/ops/students?${selection}`));
    if (selected && latestScope.current === selectionScope) {
      setSel(new Set(selected.ids));
      setEligible(new Set(selected.eligibleIds ?? []));
    }
  };

  const markLeft = async () => {
    const n = sel.size;
    if (!window.confirm(translate("Remove {value1} from the hostel list (left the hostel)? Their accounts are switched off; their orders and payments stay in the register. You can restore them later from “Left hostel”.", { value1: plural(n, 'student') }))) return;
    const r = await run(() => api<{ changed: number; blocked: string[] }>('/admin/students/leave', { body: { ids: [...sel] } }));
    if (!r) return;
    toast(translate("{value1} removed from the list{value2}", { value1: plural(r.changed, 'student'), value2: r.blocked.length ? `. Not removed (laundry at the counter or money due): ${r.blocked.join(', ')}` : '' }), r.blocked.length ? 'bad' : 'ok');
    clearSelection();
    if (grid.page) grid.setPage(0);
    else void list.reload();
  };
  async function reissue(ids: number[]) {
    const message = translate("Generate or replace access codes for eligible students in this selection of {value1}?", { value1: plural(ids.length, 'student') });
    if (!window.confirm(message)) return;
    const r = await run(() => api<{ codes: ClaimCode[]; skipped: number }>('/admin/students/reissue', { body: { ids } }));
    if (r) {
      toast(translate("Codes issued {value1} · Ineligible {value2}", { value1: r.codes.length, value2: r.skipped }));
      setCodes(r.codes);
    }
  }
  async function emailUnclaimed() {
    const result = await run(() => api<{ ids: number[] }>('/ops/students?status=UNCLAIMED&selection=MATCHING'));
    if (!result) return;
    if (result.ids.length) setEmailIds(result.ids);
    else toast(translate("No unclaimed accounts."));
  }
  const restore = async (s: Student) => {
    if (await run(() => api(`/admin/students/${s.id}/restore`, { method: 'POST' }), translate("{value1} is back on the list", { value1: s.name })) === undefined) return;
    toggle([s.id], false);
    if (grid.page && rows.length === 1) grid.setPage(grid.page - 1);
    else void list.reload();
  };
  const deleteStudents = async () => {
    if (!deleteIds) return;
    const result = await run(() => api<{ deleted: number; blocked: number; skipped: number }>('/admin/students/removed', { method: 'DELETE', body: { ids: deleteIds } }));
    if (!result) return;
    const summary = [translate("Student profiles deleted: {value1}.", { value1: result.deleted })];
    if (result.blocked) summary.push(translate("Open orders or balances prevented {value1} deletions.", { value1: result.blocked }));
    if (result.skipped) summary.push(translate("Profiles no longer in Left hostel: {value1}.", { value1: result.skipped }));
    toast(summary.join(' '), result.blocked || result.skipped ? 'bad' : 'ok');
    setDeleteIds(null);
    clearSelection();
    if (grid.page) grid.setPage(0);
    else void list.reload();
  };
  const reset = async (s: Student) => {
    if (!window.confirm(translate("Give {value1} a new temporary password? Their old password stops working and they are signed out everywhere.", { value1: s.name }))) return;
    const r = await run(() => api<{ tempPassword: string }>(`/ops/students/${s.id}/reset-password`, { method: 'POST' }));
    if (r) setTemp({ name: s.name, pass: r.tempPassword });
  };

  return (
    <div className="stack">
      <HeaderContent>
        <Button icon="clock" onClick={() => setSheet('plan')}>{translate("Plan dates")}</Button>
        <Button icon="plus" onClick={() => setSheet('add')}>{translate("Add student")}</Button>
        <Button busy={busy} onClick={emailUnclaimed}>{translate("Resend unclaimed")}</Button>
        <Button tone="primary" icon="plus" onClick={() => setSheet('import')}>{translate("Add from Excel")}</Button>
      </HeaderContent>
      <HeaderContent info>
        <Fact title="Total Students">{overview?.totals.students.toLocaleString()??'—'} enrolled</Fact>
        <Fact title="Hostel Coverage">{hostels.data?.hostels.length??'—'} hostels</Fact>
        <Fact title="Default Plan">{overview?.ops?.semesterStart && overview.ops.semesterEnd?planPeriod(overview.ops.semesterStart,overview.ops.semesterEnd):'No dates'}</Fact>
        <Fact title="Showing">{current?plural(current.total,'student'):'…'}</Fact>
        <Fact title="Account access">Registration codes</Fact>
      </HeaderContent>
      <div className="filters">
        <input className="grow" value={f.q} onChange={set('q')} placeholder={translate("Search name, ID card, mobile or room")} aria-label={translate("Search students")} />
        <select value={f.status} onChange={set('status')} aria-label={translate("Account status")}><option value="">{translate("Everyone on the list")}</option><option value="UNCLAIMED">{translate("Unclaimed")}</option><option value="PENDING">{translate("Waiting for approval")}</option><option value="ROOM_CHANGES">{translate("Room changes")}</option><option value="ACTIVE">{translate("Approved")}</option><option value="REJECTED">{translate("Rejected")}</option><option value="SUSPENDED">{translate("On hold")}</option><option value="LEFT">{translate("Left hostel (removed)")}</option></select>
        <select value={f.hostelId} onChange={set('hostelId')} aria-label={translate("Hostel")}><option value="">{translate("All hostels")}</option>{hostels.data?.hostels.map(h => <option key={h.id} value={h.id}>{h.name}</option>)}</select>
        <select value={f.plan} onChange={set('plan')} aria-label={translate("Hostel plan")}><option value="">{translate("Any plan")}</option><option value="VALID">{translate("Plan valid")}</option><option value="UPCOMING">{translate("Plan not started")}</option><option value="EXPIRED">{translate("Plan ended")}</option><option value="WALKIN">{translate("Walk-ins")}</option></select>
        {leftView && <Button tone="danger" icon="trash" disabled={!sel.size} busy={busy} onClick={() => setDeleteIds([...sel])}>{translate("Delete permanently")}</Button>}
      </div>
      {deleteIds && <Sheet title={translate("Delete permanently")} onClose={() => { if (!busy) setDeleteIds(null); }}>
        <div className="stack">
          <p>{translate("Delete the profiles and sign-in details for {value1}? This cannot be undone. Past orders and payments will remain under “Deleted student”.", { value1: plural(deleteIds.length, 'student') })}</p>
          <div className="btn-pair">
            <Button disabled={busy} onClick={() => setDeleteIds(null)}>{translate("Cancel")}</Button>
            <Button tone="danger" busy={busy} onClick={deleteStudents}>{translate("Delete permanently")}</Button>
          </div>
        </div>
      </Sheet>}
      {sheet === 'add' && <OfficeStudentForm hostels={hostels.data?.hostels ?? []} close={() => setSheet(null)} done={entries => { setSheet(null); setCodes(entries); void list.reload(); }} />}
      {codes && <Sheet title={translate("Claim codes")} onClose={() => setCodes(null)}><CodeList codes={codes} /></Sheet>}
      {codeStudent && <StudentAccessCode student={codeStudent} close={() => setCodeStudent(null)} />}
      {emailIds && <Sheet title={translate("Email access codes")} onClose={() => { if (!mailing) setEmailIds(null); }}>
        <StudentCodeEmails ids={emailIds} onBusy={setMailing} />
      </Sheet>}
      {sheet === 'import' && <ImportSheet type="students" close={() => setSheet(null)} onDone={() => void list.reload()} />}
      {(sheet === 'plan' || sheet === 'selected-plan') && <PlanDates ids={sheet === 'selected-plan' ? [...sel] : undefined} hostels={hostels.data?.hostels ?? []} close={() => setSheet(null)} onDone={() => { setSheet(null); void list.reload(); }} />}
      {temp && <div className="temp-pass" role="status"><span>{translate("Temporary password for")}{" "}{temp.name}</span><b>{temp.pass}</b><small>{translate("Tell them in person. It works for 7 days; they choose a new one at sign-in.")}</small></div>}
      {list.error ? <ErrorNote error={list.error} retry={list.reload} /> : !current ? <Loading /> : (
        <>
          {sel.size>0 && <div className="row-between student-selection">
            <p className="muted small">{plural(current.total, 'student')}{leftView ? translate(" removed from the hostel list") : ''}</p>
            <div className="student-selection-actions">
              {sel.size > 0 && <>
                <span className="small" role="status">{sel.size}{" "}{translate("selected")}</span>
                <Button size="sm" tone="plain" disabled={busy} onClick={clearSelection}>{translate("Clear")}</Button>
              </>}
            </div>
          </div>}
          {!leftView && sel.size > 0 && <div className="student-bulk-actions btn-pair" role="region" aria-label={translate("Selected students")}>
            {!!eligible.size && <>
              <Button icon="lock" busy={busy} onClick={() => void reissue([...eligible])}>{translate("Generate or reissue access codes")}</Button>
              <Button icon="megaphone" disabled={busy} onClick={() => setEmailIds([...eligible])}>{translate("Email access codes")}</Button>
            </>}
            <Button icon="clock" disabled={busy} onClick={() => setSheet('selected-plan')}>{translate("Plan dates")}</Button>
            <Button tone="danger" icon="x" busy={busy} onClick={markLeft}>{translate("Remove (left hostel)")}</Button>
          </div>}
          <GridFrame grid={grid} total={current.total} shown={rows.length} minWidths={STUDENT_MIN_WIDTHS} scrollLabel={translate("Students")}>
            {allOn && current.total > rows.length && sel.size < current.total && <div className="table-selection">
              <Button size="sm" disabled={busy} onClick={selectAllMatching}>
                {translate("Select all {value1} matching students", { value1: current.total.toLocaleString(uiLocale()) })}
              </Button>
            </div>}
            <AdminTable className="ledger fit student-directory" selectable={false} tableView={tableView} serverColumns
              leadingHeader={<PageCheck checked={allOn} disabled={busy} mixed={!allOn && rows.some(r => sel.has(r.id))}
                onChange={on => toggle(rows.map(r => r.id), on)} />}
              headers={<>
                {STUDENT_COLUMNS.map(column=><th key={column.key} scope="col" data-column={column.key} style={{minWidth:STUDENT_MIN_WIDTHS[column.key]}}
                  className={column.numeric?'num':undefined}>{translate(column.label)}</th>)}
                {STUDENT_EXTRA_COLUMNS.map(column=><th key={column.key} scope="col" data-column={column.key} data-optional>{column.label}</th>)}
              </>}>
                {rows.map(s => (
                  <tr key={s.id} className={sel.has(s.id) ? 'sel' : ''} onClick={() => open.student(s.id)} aria-haspopup="dialog" tabIndex={0} onKeyDown={e => {if(!e.repeat && e.target===e.currentTarget && (e.key==='Enter'||e.key===' ')) {e.preventDefault();open.student(s.id)}}}>
                    <td className="check-col" onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
                      <input type="checkbox" checked={sel.has(s.id)} disabled={busy}
                        onChange={e => toggle([s.id], e.target.checked)} aria-label={translate("Select {value1}", { value1: s.name })} />
                    </td>
                    <td><span className="who-cell"><Avatar name={s.name} photo={s.photo} size={32} /><b title={s.name}>{s.name}</b></span></td>
                    <td><span className="ord" title={s.id_card_no}>{s.id_card_no}</span></td>
                    <td>{s.mobile || <span className="muted">–</span>}</td>
                    <td>{when(s.created_at, 'date')}</td>
                    <td>{s.room_no || <span className="muted">–</span>}
                      {s.pending_room_no && s.pending_room_no !== s.room_no && <small className="bad">{translate("Moving to")}{" "}{s.pending_room_no}</small>}</td>
                    <td>{s.hostel_name || <span className="muted">–</span>}
                      {s.pending_hostel_id && s.pending_hostel_id !== s.hostel_id ? <small className="bad">{translate("Moving to")}{" "}{s.pending_hostel_name}</small> : null}</td>
                    <td>{s.claimable && !s.claimed_at ? <span className="muted">–</span> : when(s.claimed_at ?? s.created_at, 'date')}</td>
                    <td>{s.kind === 'WALKIN' ? <span className="muted">–</span> : s.valid_until || s.valid_from
                      ? <span className={(s.valid_until && s.valid_until < today) || (s.valid_from && s.valid_from > today) ? 'bad' : ''}>{planPeriod(s.valid_from, s.valid_until)}</span>
                      : <span className="muted">{translate("No dates")}</span>}</td>
                    <td className="num">{s.month_orders}<small>{kg(s.month_kg)}</small></td>
                    <td className="num">{s.open_orders || <span className="muted">–</span>}</td>
                    <td className="student-account-status">{s.left_at ? <span className="pill acc-suspended">{translate("Left hostel")}</span> : <span className={`pill acc-${s.status.toLowerCase()}`}>{translate(label[s.status])}</span>}
                      {s.left_at && <small>{translate("Left {value1}", { value1: when(s.left_at, 'date') })}</small>}
                      {!!s.claimable && <small>{translate("Not claimed")}</small>}</td>
                    <td className="student-actions" onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}><div className="row-actions">
                      {canIssueCode(s) && <Button size="sm" disabled={busy} onClick={() => setCodeStudent(s)}>{translate("View access code")}</Button>}
                      {s.left_at ? <Button size="sm" busy={busy} onClick={() => restore(s)}>{translate("Restore")}</Button>
                        : s.kind !== 'WALKIN' && <Button size="sm" icon="lock" busy={busy} onClick={() => reset(s)} title={translate("Reset {value1}'s password", { value1: s.name })} aria-label={translate("Reset {value1}'s password", { value1: s.name })}>{translate("Reset")}</Button>}
                    </div></td>
                    {STUDENT_EXTRA_COLUMNS.map(c=><td key={c.key}>{c.value(s)??'–'}</td>)}
                  </tr>
                ))}
            </AdminTable>
          </GridFrame>
        </>
      )}
    </div>
  );
}

function StudentAccessCode({ student, close }: { student: Student; close: () => void }) {
  const code = useLoad(() => api<ClaimCode>(`/admin/students/${student.id}/claim-code`), [student.id]);
  const { run, busy } = useAction();
  const [mailing, setMailing] = useState(false);
  const generate = async () => {
    if (!window.confirm(translate("Replace the claim code for {value1}?", { value1: student.name }))) return;
    const result = await run(() => api<{ codes: ClaimCode[] }>('/admin/students/reissue', { body: { studentId: student.id } }));
    if (result?.codes[0]) await code.reload();
  };
  return <Sheet title={translate("Access code for {value1}", { value1: student.name })} onClose={() => { if (!mailing && !busy) close(); }}>
    <div className="stack">
      {code.error ? <ErrorNote error={code.error} /> : code.data ? <CodeList codes={[code.data]} /> : <Loading />}
      <Button icon="lock" busy={busy} disabled={mailing} onClick={generate}>{translate("Generate or reissue access codes")}</Button>
      {code.data && !code.error && <StudentCodeEmails ids={[student.id]} onBusy={setMailing} />}
    </div>
  </Sheet>;
}

/* ------------------------------------------------------------------ staff */

type StaffRow = { email:string|null;custom_role_id?:number|null;custom_role_name?:string|null;role_name:EmployeeRole; permissions:string;status:string; id: number; name: string; login_id: string; mobile: string | null; role: 'STAFF' | 'ADMIN'; active: number; created_at: string; month_received: number; month_delivered: number; month_collected: number; last_active: string | null };

const STAFF_COLUMNS = [
  { key: 'name', label: 'Name' },
  { key: 'username', label: 'Username' },
  { key: 'mobile', label: 'Mobile phone' },
  { key: 'role', label: 'Role' },
  { key: 'workspaces', label: 'Workspaces' },
  { key: 'account-created', label: 'Account created date' },
  { key: 'taken', label: 'Taken this month', numeric: true },
  { key: 'handed-over', label: 'Handed over', numeric: true },
  { key: 'collected', label: 'Collected', numeric: true },
  { key: 'last-active', label: 'Last active' },
  { key: 'status', label: 'Status' },
  { key: 'actions', label: 'Actions' },
];
const STAFF_COLUMN_KEYS = STAFF_COLUMNS.map(column => column.key);

function Staff({ me, readOnly, places }: { me: User; readOnly:boolean; places:Place[] }) {
  const list = useLoad(() => api<{ rows: StaffRow[] }>('/admin/staff'), []);
  const access = useLoad(()=>api<{rows:{user_id:number;workspace_id:number;can_enrol_students?:number}[]}>('/admin/staff/access'),[]);
  const superAdmin = me.employee?.role_name === 'SUPER_ADMIN';
  const roleList = useLoad(()=>superAdmin ? api<{rows:CustomRole[]}>('/admin/staff/roles') : Promise.resolve({rows:[]}),[superAdmin]);
  const roles = roleList.data?.rows ?? [];
  const [managingRoles,setManagingRoles] = useState(false);
  const [editingAccess,setEditingAccess] = useState<StaffRow|null>(null);
  const assigned=(id:number)=>access.data?.rows.filter(a=>a.user_id===id).map(a=>a.workspace_id) || [];
  const workspacesFor = (s: StaffRow) => {
    if (s.role_name === 'SUPER_ADMIN') return translate("All workspaces");
    if (!access.data) return '–';
    const ids = assigned(s.id);
    return places.filter(w => ids.includes(w.id)).map(w => w.name).join(', ') || translate("No access yet");
  };
  const tableView=useTableView('staff');
  const grid=useGrid('staff',[tableView.query],{},[...STAFF_COLUMN_KEYS,'email']);
  const staffRows=list.data?.rows??[];
  const [staffTotal,setStaffTotal]=useState<number>();
  const visibleTotal=staffTotal??staffRows.length;
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [work, setWork] = useState<StaffRow | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [temp, setTemp] = useState<{ id: number; pass: string } | null>(null);
  const selected = list.data?.rows.find(s => s.id === selectedId);
  const { busy, run } = useAction();
  const closeStaff = () => { setSelectedId(null); setTemp(null); };
  const toggle = async (s: StaffRow) => {
    if (s.active && !window.confirm(translate("Switch off {value1}? They will be signed out and cannot sign in again until switched back on. Their past records stay.", { value1: s.name }))) return;
    if (await run(() => api(`/admin/staff/${s.id}`, { method: 'PATCH', body: { active: !s.active } }), s.active ? translate("{value1} switched off", { value1: s.name }) : translate("{value1} switched on", { value1: s.name })) !== undefined) void list.reload();
  };
  const reset = async (s: StaffRow) => {
    if (!window.confirm(translate("Reset {value1}'s password?", { value1: s.name }))) return;
    const r = await run(() => api<{ tempPassword: string }>(`/admin/staff/${s.id}/reset-password`, { method: 'POST' }));
    if (r) setTemp({ id: s.id, pass: r.tempPassword });
  };
  return (
    <div className="stack">
      <HeaderContent info><p className="muted">{translate("People who can sign in to the counter or this office. Switch someone off when they leave; their history stays.")}</p></HeaderContent><HeaderContent>
        {superAdmin && <Button icon="edit" onClick={()=>setManagingRoles(true)}>Custom roles</Button>}
        {!readOnly && <><Button icon="download" onClick={() => setImporting(true)}>{translate("Add from Excel")}</Button><Button tone="primary" icon="plus" onClick={() => setAdding(true)}>{translate("Add staff")}</Button></>}
      </HeaderContent>
      {!list.data ? <Loading /> : (
        <GridFrame grid={grid} total={visibleTotal} shown={Math.max(0,Math.min(grid.size,visibleTotal-grid.offset))} scrollLabel={translate("Team & access")}>
          <AdminTable className="ledger fit staff-directory" tableView={tableView} offset={grid.offset}
            clientPage={{size:grid.size,offset:grid.offset,setTotal:setStaffTotal}} headers={<>
              {STAFF_COLUMNS.map(column => <th key={column.key} scope="col" data-column={column.key} className={column.numeric ? 'num' : undefined}>{translate(column.label)}</th>)}
            <th data-column="email" data-optional>Email</th>
            </>}>
              {staffRows.map(s => (
                <tr key={s.id} className={s.active ? '' : 'off'} onClick={() => setSelectedId(s.id)}>
                  <td data-value={s.name}><b>{s.name}</b>{s.id === me.id && <small>{translate("You")}</small>}</td>
                  <td className="ord">{s.login_id}</td>
                  <td>{s.mobile || <span className="muted">–</span>}</td>
                  <td>{s.custom_role_name ?? roleLabels[s.role_name] ?? s.role}</td>
                  <td><span className="table-brief">{workspacesFor(s)}</span></td>
                  <td data-value={s.created_at}>{when(s.created_at, 'date')}</td>
                  <td className="num">{s.month_received}</td>
                  <td className="num">{s.month_delivered}</td>
                  <td className="num" data-value={s.month_collected}>{rupees(s.month_collected)}</td>
                  <td data-value={s.last_active??''}>{s.last_active ? ago(s.last_active) : <span className="muted">{translate("Never")}</span>}</td>
                  <td className="staff-status"><StaffStatus person={s} /></td>
                  <td className="staff-actions"><div className="row-actions">
                    <Button size="sm" icon="next" aria-label={translate("Open {value1}", { value1: s.name })} onClick={event => { event.stopPropagation(); setSelectedId(s.id); }}>{translate("Open")}</Button>
                  </div></td>
                  <td>{s.email||'–'}</td>
                </tr>
              ))}
            </AdminTable>
        </GridFrame>
      )}
      {selected && !editingAccess && !work && <Sheet title={selected.name} onClose={closeStaff} size="sm">
        <div className="stack staff-detail">
          <dl className="facts">
            <div><dt>{translate("Username")}</dt><dd>{selected.login_id}</dd></div>
            <div><dt>{translate("Mobile phone")}</dt><dd>{selected.mobile || '–'}</dd></div>
            <div><dt>{translate("Role")}</dt><dd>{selected.custom_role_name ?? roleLabels[selected.role_name] ?? selected.role}</dd></div>
            <div><dt>{translate("Workspaces")}</dt><dd>{workspacesFor(selected)}</dd></div>
            <div><dt>{translate("Account created date")}</dt><dd>{when(selected.created_at, 'date')}</dd></div>
            <div><dt>{translate("Status")}</dt><dd><StaffStatus person={selected} /></dd></div>
          </dl>
          {temp?.id === selected.id && <div className="temp-pass" role="status">
            <span>{translate("Temporary password for")}{" "}{selected.name}</span>
            <b>{temp.pass}</b><small>{translate("They will choose a new one after signing in.")}</small>
          </div>}
          <div className="staff-detail-actions">
            <Button icon="chart" onClick={() => setWork(selected)}>{translate("Work")}</Button>
            {superAdmin && selected.id!==me.id && access.data && <Button icon="edit" onClick={() => setEditingAccess(selected)}>{translate("Edit access")}</Button>}
            {!readOnly && <Button icon="lock" busy={busy} onClick={() => reset(selected)}>{translate("Reset password")}</Button>}
            {!readOnly && selected.id !== me.id && <Button busy={busy} tone={selected.active ? 'danger' : 'quiet'} onClick={() => toggle(selected)}>{selected.active ? translate("Switch off") : translate("Switch on")}</Button>}
          </div>
        </div>
      </Sheet>}
      {editingAccess && <AccessForm person={editingAccess} places={places} roles={roles} initial={assigned(editingAccess.id)}
        initialEnrolment={access.data?.rows.filter(row=>row.user_id===editingAccess.id && row.can_enrol_students).map(row=>row.workspace_id) ?? []} close={()=>setEditingAccess(null)} done={()=>{setEditingAccess(null);void access.reload();void list.reload();}}/>}
      {adding && <AddStaff places={places} roles={roles} close={() => setAdding(false)} onDone={() => { setAdding(false); void list.reload(); void access.reload(); }} />}
      {importing && <ImportSheet type="staff" close={() => setImporting(false)} onDone={() => void list.reload()} />}
      {managingRoles && (roleList.data ? <CustomRolesSheet roles={roles} close={()=>setManagingRoles(false)}
        changed={()=>{void roleList.reload();void list.reload();}}/> :
        <Sheet title="Custom roles" onClose={()=>setManagingRoles(false)}>
          {roleList.error ? <ErrorNote error={roleList.error} retry={roleList.reload}/> : <Loading/>}
        </Sheet>)}
      {work && <StaffWork id={work.id} name={work.name} close={() => setWork(null)} />}
    </div>
  );
}

function StaffStatus({ person }: { person: StaffRow }) {
  return <span className={`pill ${person.active ? 'acc-active' : 'acc-suspended'}`}>{person.active ? translate("Active") : translate("Switched off")}</span>;
}

function WorkspaceChecks({places, ids, set}: {places:Place[]; ids:number[]; set:(ids:number[])=>void}) {
  return <fieldset className="workspace-checks"><legend>{translate("Where can they work?")}</legend>{places.map(w=><label key={w.id}>
    <input type="checkbox" checked={ids.includes(w.id)} onChange={e=>set(e.target.checked?[...ids,w.id]:ids.filter(id=>id!==w.id))}/>{w.name}
  </label>)}</fieldset>;
}
function AccessForm({person,places,roles,initial,initialEnrolment,close,done}: {
  person:StaffRow; places:Place[]; roles:CustomRole[]; initial:number[]; initialEnrolment:number[]; close:()=>void; done:()=>void;
}) {
  const [ids,setIds]=useState(initial);
  const [selectedRole,setSelectedRole] = useState(person.custom_role_id ? 'custom:'+person.custom_role_id : person.role_name as string);
  const customRole = roles.find(role=>'custom:'+role.id===selectedRole);
  const role = customRole?.base_role ?? (selectedRole.startsWith('custom:') ? person.role_name : selectedRole as EmployeeRole);
  const isCustom = selectedRole.startsWith('custom:');
  const [permissions,setPermissions]=useState<string[]>(()=>JSON.parse(person.permissions));
  const [email,setEmail]=useState(person.email||'');
  const [status,setStatus]=useState(person.status);
  const history=useLoad(()=>api<{rows:{created_at:string;method:string;outcome:string}[]}>('/admin/staff/'+person.id+'/logins'),[]);
  const [enrolment,setEnrolment]=useState(initialEnrolment);
  const {busy,error,submit}=useFormAction();
  const campuses=places.filter(w=>w.kind==='CAMPUS' && ids.includes(w.id));
  return <Sheet title={'Access for '+person.name} onClose={close}><form className="stack" onSubmit={async e=>{
    e.preventDefault();
    if(await submit(()=>api('/admin/staff/'+person.id+'/access',{method:'PUT',body:{workspaces:ids,enrolment,role_name:role,custom_role_id:isCustom ? Number(selectedRole.slice(7)) : null,permissions,email,status}}),translate("Access saved"))) done();
  }}>
    <Field label="Role"><select aria-label="Role" value={selectedRole} onChange={event=>{
      const value = event.target.value;
      const custom = roles.find(item=>'custom:'+item.id===value);
      setSelectedRole(value);
      setPermissions(custom?.permissions ?? roleDefaults[value as EmployeeRole]);
    }}>
      <optgroup label="Built-in roles">{Object.entries(roleLabels).map(([key,label])=><option key={key} value={key}>{label}</option>)}</optgroup>
      {roles.length>0 && <optgroup label="Custom roles">{roles.map(item=><option key={item.id} value={'custom:'+item.id}>{item.name}</option>)}</optgroup>}
      {isCustom && !customRole && <option value={selectedRole}>{person.custom_role_name ?? 'Custom role'}</option>}
    </select></Field>
    <Field label="Email"><input type="email" value={email} onChange={e=>setEmail(e.target.value)}/></Field>
    <Field label="Status"><select value={status} onChange={e=>setStatus(e.target.value)}>{['ACTIVE','SUSPENDED','INACTIVE'].map(v=><option key={v}>{v}</option>)}</select></Field>
    <fieldset className="workspace-checks"><legend>Permissions</legend>{Object.entries(permissionLabels).map(([k,v])=><label key={k}><input type="checkbox" disabled={role==='SUPER_ADMIN' || isCustom} checked={(customRole?.permissions ?? permissions).includes(k)} onChange={e=>setPermissions(e.target.checked?[...permissions,k]:permissions.filter(p=>p!==k))}/>{v}</label>)}</fieldset>
    {isCustom && <p className="muted small">Edit these permissions in Custom roles.</p>}
    <details><summary>Recent sign-ins</summary>{history.data?.rows.map((r,i)=><p key={i}>{when(r.created_at)} · {r.method} · {r.outcome}</p>)}</details>
    <Button type="button" onClick={()=>submit(()=>api('/admin/staff/'+person.id+'/revoke',{method:'POST'}),'Sessions revoked')}>Sign out all devices</Button>
    <WorkspaceChecks places={places} ids={ids} set={next=>{setIds(next);setEnrolment(prev=>prev.filter(id=>next.includes(id)));}}/>
    {!!campuses.length && <fieldset className="workspace-checks">
      <legend>{translate("Allow adding students")}</legend>
      {campuses.map(w=><label key={w.id}>
        <input type="checkbox" checked={enrolment.includes(w.id)}
          onChange={event=>setEnrolment(event.target.checked?[...enrolment,w.id]:enrolment.filter(id=>id!==w.id))}/>
        {w.name}
      </label>)}
    </fieldset>}
    {error && <ErrorNote error={error}/>}
    <Button type="submit" tone="primary" busy={busy} disabled={role!=='SUPER_ADMIN' && !ids.length}>{translate("Save access")}</Button>
  </form></Sheet>;
}

function AddStaff({ close, onDone, places, roles }: { places:Place[]; roles:CustomRole[]; close: () => void; onDone: () => void }) {
  const [ids,setIds]=useState(()=>places.filter(place=>String(place.id)===selectedWorkspace()).map(place=>place.id));
  const [customId,setCustomId]=useState<number>();
  const customRole=roles.find(role=>role.id===customId);
  const [f, setF] = useState({ name: '', loginId: '', mobile: '', email:'', password: '', role: 'STAFF' as 'STAFF' | 'ADMIN' });
  const { busy, error, submit } = useFormAction();
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (await submit(() => api('/admin/staff', { body: {...f,custom_role_id:customId,workspaces:ids} }), translate("Account created for {value1}", { value1: f.name }))) onDone();
  };
  return (
    <Sheet title={translate("Add staff")} onClose={close} size="sm">
      <form className="stack" onSubmit={save}>
        <Field label={translate("Full name")}><input value={f.name} onChange={e => setF({ ...f, name: e.target.value })} required /></Field>
        <Field label={translate("Username")} hint={translate("They sign in with this, e.g. RAMESH")}><input value={f.loginId} onChange={e => setF({ ...f, loginId: e.target.value })} autoCapitalize="characters" required /></Field>
        <Field label={translate("Mobile (optional)")}><input value={f.mobile} onChange={e => setF({ ...f, mobile: e.target.value })} inputMode="tel" /></Field>
        <Field label={translate("First password")} hint={translate("At least 8 characters. They must change it on first sign-in.")}><input value={f.password} onChange={e => setF({ ...f, password: e.target.value })} required /></Field>
        <Field label={translate("Role")}><select aria-label={translate("Role")} value={customId ? 'custom:'+customId : f.role} onChange={event=>{
          const next = event.target.value;
          const custom = roles.find(role=>'custom:'+role.id===next);
          setCustomId(custom?.id);
          setF({ ...f, role:custom ? employeePortalRole(custom.base_role) : next as 'STAFF'|'ADMIN' });
          if (custom?.base_role==='CAMPUS_MANAGER' || custom?.base_role==='STORE_MANAGER') {
            const kind = custom.base_role==='CAMPUS_MANAGER' ? 'CAMPUS' : 'RETAIL';
            setIds(current=>current.filter(id=>places.some(place=>place.id===id && place.kind===kind)));
          }
        }}>
          <optgroup label="Built-in roles"><option value="STAFF">Counter staff</option><option value="ADMIN">Admin</option></optgroup>
          {!!roles.length && <optgroup label="Custom roles">
            {roles.map(role=><option key={role.id} value={'custom:'+role.id}>{role.name}</option>)}
          </optgroup>}
        </select></Field>
        <Field label="Employee email"><input type="email" required={(customRole ? employeePortalRole(customRole.base_role) : f.role)==='ADMIN'} value={f.email} onChange={e=>setF({...f,email:e.target.value})}/></Field>
        <WorkspaceChecks places={places.filter(place=>customRole?.base_role==='CAMPUS_MANAGER' ? place.kind==='CAMPUS'
          : customRole?.base_role==='STORE_MANAGER' ? place.kind==='RETAIL' : true)} ids={ids} set={setIds}/>
        {error && <ErrorNote error={error} />}
        <Button tone="primary" block busy={busy} disabled={!ids.length}>{translate("Create account")}</Button>
      </form>
    </Sheet>
  );
}

/* ---------------------------------------------------------------- notices */

function Notices({ retail }: { retail:boolean }) {
  const office=useOffice();
  const list = useLoad(() => api<{ rows: Announcement[] }>('/admin/announcements'), []);
  const hostels = useLoad(() => api<{ hostels: Hostel[] }>('/public/info'), []);
  const [f, setF] = useState({ title: '', body: '', hostelId: '', expiresOn: '', notify: true });
  const { busy, error, submit } = useFormAction();
  const del = useAction();
  const post = async (e: FormEvent) => {
    e.preventDefault();
    if (await submit(() => api('/admin/announcements', { body: f }), f.notify ? translate("Notice posted and notification queued") : translate("Notice posted"))) { setF({ title: '', body: '', hostelId: '', expiresOn: '', notify: true }); void list.reload(); }
  };
  const remove = async (a: Announcement) => {
    if (!window.confirm(translate("Remove “{value1}”? The selected audience will no longer see it.", { value1: a.title }))) return;
    if (await del.run(() => api(`/admin/announcements/${a.id}`, { method: 'DELETE' }), translate("Notice removed")) !== undefined) void list.reload();
  };
  return (
    <div className="ad-two">
      <form className="ad-card stack" onSubmit={post}>
        <div className="row-between"><h2>{translate("Post a notice")}</h2><small className="muted">{office.place.name}</small></div>
        <Field label={translate("Title")}><input value={f.title} onChange={e => setF({ ...f, title: e.target.value })} placeholder={translate("e.g. Counter closed on Sunday")} maxLength={80} /></Field>
        <Field label={translate("Message")}><textarea rows={4} value={f.body} onChange={e => setF({ ...f, body: e.target.value })} maxLength={600} placeholder={translate("Message for this workspace")} /></Field>
        <div className="field-row">
          {!retail && <Field label={translate("Who sees it")}><select value={f.hostelId} onChange={e => setF({ ...f, hostelId: e.target.value })}><option value="">{translate("All students")}</option>{hostels.data?.hostels.map(h => <option key={h.id} value={h.id}>{h.name}{" "}{translate("only")}</option>)}</select></Field>}
          <Field label={translate("Hide after (optional)")}><input type="date" value={f.expiresOn} min={todayKey()} onChange={e => setF({ ...f, expiresOn: e.target.value })} /></Field>
        </div>
        <Switch checked={f.notify} onChange={notify => setF({ ...f, notify })} label={translate("Also send as a notification")} hint={translate("Shows on the bell icon for people in this workspace")} />
        <div className="ad-card notice-preview">
          <b>{translate("Audience")}</b>
          <p>{retail ? translate("All customers in this workspace") : f.hostelId ? hostels.data?.hostels.find(h => String(h.id) === f.hostelId)?.name ?? translate("Selected hostel") : translate("All students in this workspace")}</p>
          <small>{f.notify ? translate("Notice and in-app notification") : translate("Notice only")} · {f.expiresOn ? translate("Hides after {value1}", { value1: f.expiresOn }) : translate("No expiry")}</small>
        </div>
        {error && <ErrorNote error={error} />}
        <Button tone="primary" busy={busy} icon="megaphone" disabled={f.title.trim().length < 3 || f.body.trim().length < 3}>{translate("Post notice")}</Button>
      </form>
      <section className="stack ad-card ops-notices">
        <div className="row-between"><h2>{translate("Showing to")}{" "}{retail?translate("customers"):translate("students")}</h2><small className="muted">{list.data?.rows.filter(row=>!row.expired).length??'—'} active</small></div>
        {list.error ? <ErrorNote error={list.error} retry={list.reload} /> : !list.data ? <Loading /> : !list.data.rows.length ? <Empty icon="megaphone" title={translate("No active notices")}>{translate("Post holidays, closures or timing changes here.")}</Empty> : list.data.rows.map(a => (
          <article key={a.id} className={`ad-card notice-item${a.expired ? ' expired' : ''}`}>
            <div className="row-between"><b>{a.title}</b><Button size="sm" tone="plain" icon="x" onClick={() => remove(a)} aria-label={translate("Remove {value1}", { value1: a.title })} /></div>
            <p>{a.body}</p>
            <small className="muted">{a.hostel_name ? translate("{value1} only", { value1: a.hostel_name }) : retail?translate("All customers"):translate("All students")}{translate(". Posted")}{" "}{ago(a.created_at)}{" "}{translate("by")}{" "}{a.created_by_name}.{a.expires_on ? ` ${a.expired ? 'Expired' : 'Hides after'} ${when(`${a.expires_on}T12:00:00`, 'date')}.` : ''}</small>
          </article>
        ))}
      </section>
    </div>
  );
}

/* ---------------------------------------------------------------- reports */

type Report = {
  receipts: { cash: number; upi: number; retained: number; undated: number; unknownMethod: number };
  totals: { orders: number; kg: number; clothes: number; delivered: number; cancelled: number; students: number; mismatches: number; extra_kg: number; express: number };
  money: { billed:number; due_recent:number; due_mid:number; due_old:number; retained:number; average_order:number|null; per_kg:number|null; collected: number; cash: number; upi: number; due: number; waived: number };
  byHostel: { name: string; orders: number; kg: number; clothes: number }[];
  byService?: { name: string; orders: number; kg: number; clothes: number; collected: number }[];
  byStaff: { name: string; received: number; delivered: number }[];
  topStudents: { id:number; name: string; id_card_no: string; orders: number; kg: number }[];
};

function Reports({ retail, place }: { retail:boolean; place: Place }) {
  const today = officeDate(place);
  const presets = [
    { key: 'today', label: 'Today', from: today, to: today },
    { key: 'week', label: 'Last 7 days', from: shiftDay(today, -6), to: today },
    { key: 'month', label: 'This month', from: `${today.slice(0, 7)}-01`, to: today },
    { key: 'last', label: 'Last month', from: (() => { const d = new Date(`${today.slice(0, 7)}-01T12:00:00`); d.setMonth(d.getMonth() - 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`; })(), to: shiftDay(`${today.slice(0, 7)}-01`, -1) },
  ];
  const [r, setPeriod] = useState(() => officeFilters({ from: presets[2].from, to: presets[2].to }));
  const [section, setSection] = useState<'laundry' | 'money'>(() => officeQuery().get('section') === 'money' ? 'money' : 'laundry');
  const setR = (next: typeof r) => { setPeriod(next); replaceOfficeFilters({ ...next, section }); };
  const rep = useLoad(() => api<Report>(`/admin/report?from=${r.from}&to=${r.to}`), [r.from, r.to]);
  const { busy, run } = useAction();
  const t = rep.data;
  return (
    <div className="stack admin-report-layout">
      <HeaderContent>
        <Segmented label={translate("Period")} value={presets.find(p => p.from === r.from && p.to === r.to)?.key ?? ''} onChange={k => { const p = presets.find(x => x.key === k)!; setR({ from: p.from, to: p.to }); }} options={presets.map(p => ({ value: p.key, label: p.label }))} />
        <Button tone="primary" icon="download" busy={busy} disabled={!r.from || !r.to || r.from > r.to} onClick={() => run(() => download(`/admin/export?${new URLSearchParams({ ...r, ...(section === 'money' ? { summary: 'money' } : {}) })}`, 'everjoy-register.xlsx'), translate("Excel file downloaded"))}>{section === 'money' ? translate("Download money report (Excel)") : translate("Download register (Excel)")}</Button>
      </HeaderContent>
      <details className="ops-extra"><summary>Custom dates, saved views &amp; {section==='laundry'?'money reports':'laundry reports'}</summary>
      <div className="filters">
        <label>{translate("From")}{" "}<input type="date" value={r.from} onChange={e => setR({ ...r, from: e.target.value })} /></label>
        <label>{translate("To")}{" "}<input type="date" value={r.to} onChange={e => setR({ ...r, to: e.target.value })} /></label>
      </div>
      <SavedViews page="reports" place={place} filters={{ ...r, section }} today={today} apply={fields => {
        const next = { from:fields.from || '', to:fields.to || '' };
        const nextSection = fields.section === 'money' ? 'money' : 'laundry';
        setPeriod(next);
        setSection(nextSection);
        replaceOfficeFilters({ ...next, section:nextSection });
      }}/>
      <Segmented label={translate("Report section")} value={section} onChange={next => { setSection(next); replaceOfficeFilters({ ...r, section: next }); }}
        options={[{ value: 'laundry', label: 'Laundry' }, { value: 'money', label: 'Money' }]} />
      <p className="muted small">{place.name} · {r.from || translate("Choose a start date")}{" "}{translate("to")}{" "}{r.to || translate("Choose an end date")}</p>
      </details>
      {rep.error ? <ErrorNote error={rep.error} retry={rep.reload} /> : !t || rep.loading ? <Loading /> : (
        <>
          <div className="ad-grid">
            {section === 'laundry' && <ReportBlock title={translate("Laundry Summary")}>
              <Row k="Orders" v={t.totals.orders} /><Row k="Clothes" v={t.totals.clothes} /><Row k="Weight" v={kg(t.totals.kg)} />
              <Row k="Handed over" v={t.totals.delivered} /><Row k="Cancelled" v={t.totals.cancelled} /><Row k={retail?"Customers":"People served"} v={t.totals.students} />
              <Row k="Count mismatches at pickup" v={t.totals.mismatches} warn={t.totals.mismatches > 0} />
            </ReportBlock>}
            {section === 'money' && <ReportBlock title={translate("Payments on orders received in period")}>
              <Row k="Billed" v={rupees(t.money.billed)} />
              <Row k="Paid on these orders" v={rupees(t.money.collected)} /><Row k="Cash" v={rupees(t.money.cash)} /><Row k="UPI" v={rupees(t.money.upi)} />
              <Row k="Still due" v={rupees(t.money.due)} warn={t.money.due > 0} /><Row k="Waived" v={rupees(t.money.waived)} />
              <Row k="Due for 0–7 days" v={rupees(t.money.due_recent)} />
              <Row k="Due for 8–30 days" v={rupees(t.money.due_mid)} />
              <Row k="Due for over 30 days" v={rupees(t.money.due_old)} />
              <Row k="Average order value" v={t.money.average_order===null?'—':rupees(t.money.average_order)} />
              <Row k="Billed per kg" v={t.money.per_kg===null?'—':rupees(t.money.per_kg)} />
              {t.money.retained>0 && <Row k="Payments retained on cancellations" v={rupees(t.money.retained)}/>}
              <p className="muted small">{translate("Orders received in this period. Outstanding balances are aged from drop-off to today.")}</p>
            </ReportBlock>}
            {section === 'money' && <ReportBlock title={translate("Receipts recorded in period")}>
              <Row k="Cash" v={rupees(t.receipts.cash)} /><Row k="UPI" v={rupees(t.receipts.upi)} />
              <Row k="Other or unknown method" v={rupees(t.receipts.unknownMethod)} />
              <Row k="Included from cancelled orders" v={rupees(t.receipts.retained)} />
              <p className="muted small">{translate("Grouped by when payment was recorded in each workspace’s local time.")}</p>
              {t.receipts.undated > 0 && <p className="muted small">{rupees(t.receipts.undated)}{" "}{translate("in older receipts have no recorded payment date and are outside the dated totals.")}</p>}
            </ReportBlock>}
            {section === 'laundry' && <ReportBlock title={translate("Staff Output")}>
              {t.byStaff.length ? t.byStaff.map(s => <Row key={s.name} k={s.name} v={`${s.received} taken, ${s.delivered} handed over`} />) : <p className="muted">{translate("No activity.")}</p>}
            </ReportBlock>}
          </div>
          {section === 'laundry' && !!t.byService?.length && (
            <ReportBlock title={translate("By service")}>
              <AdminTable detailTitle="Service totals" key={r.from + r.to} className="mini-table" headers={<><th>{translate("Service")}</th><th className="num">{translate("Orders")}</th><th className="num">{translate("Clothes")}</th><th className="num">{translate("Kg")}</th><th className="num">{translate("Paid service value")}</th></>}>{t.byService.map(x => <tr key={x.name}><td>{x.name}</td><td className="num">{x.orders}</td><td className="num">{x.clothes}</td><td className="num">{x.kg}</td><td className="num">{rupees(x.collected)}</td></tr>)}</AdminTable>
            </ReportBlock>
          )}
          {section === 'laundry' &&          <div className="ad-grid">
            {!retail && <ReportBlock title={translate("By hostel")}>
              {t.byHostel.length ? <AdminTable detailTitle="Hostel totals" key={r.from + r.to} className="mini-table" headers={<><th>{translate("Hostel")}</th><th className="num">{translate("Orders")}</th><th className="num">{translate("Clothes")}</th><th className="num">{translate("Kg")}</th></>}>{t.byHostel.map(h => <tr key={h.name}><td>{h.name}</td><td className="num">{h.orders}</td><td className="num">{h.clothes}</td><td className="num">{h.kg}</td></tr>)}</AdminTable> : <p className="muted">{translate("No orders.")}</p>}
            </ReportBlock>}
            <ReportBlock title={translate("Heaviest users")}>
              {t.topStudents.length ? <AdminTable key={r.from + r.to} className="mini-table" headers={<><th>{translate("Name")}</th><th className="num">{translate("Orders")}</th><th className="num">{translate("Kg")}</th></>}>{t.topStudents.map(s => <tr key={s.id}><td>{s.name}{s.id_card_no && <small>{s.id_card_no}</small>}</td><td className="num">{s.orders}</td><td className="num">{s.kg}</td></tr>)}</AdminTable> : <p className="muted">{translate("No orders.")}</p>}
            </ReportBlock>
          </div>}
        </>
      )}
    </div>
  );
}

const exportLabels = { orders: 'Orders', students: 'Students', customers: 'Customers', staff: 'Staff', complaints: 'Complaints' } as const;
const exportStatus = { QUEUED: 'Queued', RUNNING: 'Preparing export', READY: 'Ready to download', FAILED: 'Export failed' } as const;
type ExportJob = { id: string; dataset: keyof typeof exportLabels; state: keyof typeof exportStatus; row_count: number; created_at: string };

function DataExports({ place }: { place: Place }) {
  const action = useAction();
  const history=useLoad(()=>api<{rows:Overview['recent']}>('/admin/activity?q=BACKUP_DOWNLOADED&limit=1'),[place.id]);
  const lastBackup=history.data?.rows.find(r=>r.action==='BACKUP_DOWNLOADED');
  const [dataset, setDataset] = useState<keyof typeof exportLabels>('orders');
  const [from, setFrom] = useState(shiftDay(todayKey(), -30));
  const [to, setTo] = useState(todayKey());
  const jobs = useLoad(() => api<{jobs: ExportJob[]}>('/admin/data-exports').then(result => ({ ...result, scope: place.id })), [place.id], { every: 3000 });
  const currentJobs = jobs.data?.scope === place.id ? jobs.data.jobs : [];
  async function queue(e: FormEvent) {
    e.preventDefault();
    await action.run(async () => {
      await api('/admin/data-exports', { method: 'POST', body: { dataset, ...(dataset === 'orders' ? { from, to } : {}) } });
      await jobs.reload();
    });
  }
  return <div className="ops-exports">
    <ReportBlock title={translate("Selected Scope CSV")}>
      <p>{translate("Download records for")}{" "}<b>{place.name}</b>{" "}{translate("as CSV.")}</p>
      <form className="stack" onSubmit={queue}>
        <div className="filters">
          <Field label={translate("Report")}>
            <select value={dataset} onChange={e => setDataset(e.target.value as keyof typeof exportLabels)}>
              {Object.entries(exportLabels).map(([key,label]) => <option key={key} value={key}>{translate(label)}</option>)}
            </select>
          </Field>
          {dataset === 'orders' && <>
            <Field label={translate("From")}><input type="date" required value={from} max={to} onChange={e => setFrom(e.target.value)} /></Field>
            <Field label={translate("To")}><input type="date" required value={to} min={from} onChange={e => setTo(e.target.value)} /></Field>
          </>}
        </div>
        <div><Button type="submit" tone="primary" icon="download" busy={action.busy}>{translate("Prepare CSV")}</Button></div>
      </form>
    </ReportBlock>
    <ReportBlock title={translate("Recent exports")}>
      {jobs.error && <ErrorNote error={jobs.error} retry={jobs.reload} />}
      {jobs.loading && !currentJobs.length && <Loading />}
      {!jobs.loading && !currentJobs.length && !jobs.error && <p className="muted">{translate("No exports yet.")}</p>}
      <div className="stack">
        {currentJobs.map(job => <div className="kv" key={job.id}>
          <span>
            <b>{translate(exportLabels[job.dataset])}</b><br />
            {translate(exportStatus[job.state])} · {when(job.created_at)}
            {job.state === 'READY' && <> · {job.row_count.toLocaleString(uiLocale())}</>}
          </span>
          {job.state === 'READY' && <Button size="sm" icon="download" disabled={action.busy} onClick={() =>
            action.run(() => download(`/admin/data-exports/${job.id}/download`, 'everjoy-export.csv'))}>{translate("Download")}</Button>}
          {(job.state === 'QUEUED' || job.state === 'RUNNING') && <Button size="sm" disabled={action.busy} onClick={() =>
            action.run(async () => { await api(`/admin/data-exports/${job.id}`, { method:'DELETE' }); await jobs.reload(); })}>{translate("Cancel")}</Button>}
        </div>)}
      </div>
    </ReportBlock>
    <ReportBlock title={translate("Whole-business backup")}>
      <p>Includes orders, student records, verification logs and settings across all workspaces. Store the file securely.</p>
      {lastBackup && <p className="ops-backup">Last download in this scope · {ago(lastBackup.created_at)} by {lastBackup.actor_name||'System'}</p>}
      <Button icon="database" busy={action.busy} onClick={() => action.run(async () => {await download('/admin/backup', 'everjoy-backup.json');await history.reload()}, translate("Backup downloaded"))}>{translate("Download whole-business backup")}</Button>
    </ReportBlock>
  </div>;
}
const ReportBlock = ({ title, children }: { title: string; children: ReactNode }) => <section className="ad-card report-block"><h2>{translate(title)}</h2>{children}</section>;
const Row = ({ k, v, warn }: { k: string; v: ReactNode; warn?: boolean }) => <div className={`kv${warn ? ' warn' : ''}`}><span>{translate(k)}</span><b>{v}</b></div>;

/* --------------------------------------------------------------- settings */

type Settings = Hours & {
  store_hours_enabled:boolean;
  store_override:CounterOverride|null;
  counter_availability?:CounterAvailability;

  pickup_schedule:PickupSchedule;
  billing:BillingProfile;
  retail_support:boolean; home_delivery:boolean; delivery_selected_only:boolean;
  gst_rate:number;
  semester_plans:{from:string;until:string}[];
  student_cooldown: { duration: number; unit: 'HOURS' | 'DAYS' };
  max_kg_per_order: number; max_active_orders: number; monthly_order_limit: number; monthly_kg_limit: number; allow_paid_extra: boolean;
  extra_rate_per_kg: number; express_enabled: boolean; express_fee: number; regular_turnaround_hours: number; express_turnaround_hours: number;
  pay_before_pickup: boolean; upi_id: string; upi_name: string; upi_qr_file?: string; semester_start: string; semester_end: string; counter_hours: string;
  student_email_otp: boolean; student_email_domain: string; card_required: boolean; card_series: Series[]; order_no_format: OrderNoFormat;
  dropoff_from: string; dropoff_to: string; pickup_from: string; pickup_to: string; ready_after_days: number; express_ready_after_days: number;
  auto_status: boolean; auto_washing_hours: number; sign_dropoff: boolean; sign_pickup: boolean;
};

const SETTING_TABS = [
  { key: 'orders', label: 'Orders & limits' },
  { key: 'timings', label: 'Timings' },
  { key: 'students', label: 'Students & sign-in' },
  { key: 'laundry', label: 'Laundry offices' },
  { key: 'orderno', label: 'Order numbers' },
  { key: 'cards', label: 'Basket cards' },
  { key: 'billing', label:'Invoice details' },
] as const;
type SettingTab = typeof SETTING_TABS[number]['key'];

/** "19:00" → "7:00 PM" */
const time12 = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };

function localDateTimeField(iso:string){
  const value=new Date(iso);
  if(!Number.isFinite(value.getTime()))return '';
  return new Date(value.getTime()-value.getTimezoneOffset()*60000).toISOString().slice(0,16);
}

function Settings({ today, retail, dirtyRef }: { today:string; retail:boolean; dirtyRef: React.RefObject<boolean> }) {
  const {reload}=useOffice();
  const s = useLoad(() => api<Settings>('/admin/settings'), [], {every:60_000});
  const [draft, setDraft] = useState<Settings | null>(null);
  const availableTabs = SETTING_TABS.filter(t => t.key==='billing' ? retail : !retail || (t.key !== 'students' && t.key !== 'laundry'));
  const [tab, setTab] = useState<SettingTab>(() => { try { const stored=sessionStorage.getItem('ej-settings-tab') as SettingTab; const requested = officeQuery().get('section') || stored; return availableTabs.find(t => t.key === requested)?.key || 'orders'; } catch { return 'orders'; } });
  const { busy, error, setError, submit } = useFormAction();
  useEffect(() => {
    if (s.data) setDraft(d => d && dirtyRef.current ? { ...d, upi_qr_file: s.data!.upi_qr_file } : s.data!);
  }, [s.data, dirtyRef]);
  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(s.data);
  useEffect(() => {
    dirtyRef.current = dirty;
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => { dirtyRef.current = false; window.removeEventListener('beforeunload', warn); };
  }, [dirty, dirtyRef]);
  useEffect(() => { try { sessionStorage.setItem('ej-settings-tab', tab); } catch { /* ignore */ } }, [tab]);
  // Phones: the tab strip scrolls sideways; keep the chosen tab in view.
  useEffect(() => { document.querySelector('.tabs button.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [tab, !!draft]);
  if (!draft) return s.error ? <ErrorNote error={s.error} retry={s.reload}/> : <Loading />;
  const num = (k: keyof Settings) => (e: { target: { value: string } }) => setDraft({ ...draft, [k]: e.target.value as unknown as number });
  const text = (k: keyof Settings) => (e: { target: { value: string } }) => setDraft({ ...draft, [k]: e.target.value });
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const {gst_rate,upi_id,upi_name,upi_qr_file,pay_before_pickup,counter_availability,...rules}=draft;
    const r = await submit(() => api<Settings>('/admin/settings', { method: 'PUT', body: rules }), translate("Rules saved. They apply to new orders from now."));
    if (r) { setDraft(r); s.set(r); void reload(); }
  };
  const example = (() => {
    const d = new Date();
    const fmt = (x: Date) => x.toLocaleDateString(uiLocale(), { weekday: 'short', day: 'numeric', month: 'short' });
    const ready = new Date(d.getTime() + Number(draft.ready_after_days) * 86400_000);
    return `Given on ${fmt(d)} → ready on ${fmt(ready)} from ${time12(draft.pickup_from)}`;
  })();

  return (
    <div className="settings-page">
      <HeaderContent info><nav className="tabs" role="tablist" aria-label={translate("Rules and pricing")}>
        {availableTabs.map(t => <button key={t.key} role="tab" aria-selected={tab === t.key} className={tab === t.key ? 'on' : ''} onClick={() => setTab(t.key)}>{retail && t.key==='timings'?'Store hours':translate(t.label)}</button>)}
      </nav></HeaderContent>

      <form id="workspace-rules" onSubmit={save} className="settings-form">
        {tab==='billing' && retail && <BillingSettings p={draft.billing??blankBilling} set={billing=>setDraft({...draft,billing})} rate={draft.gst_rate}/>}
        {tab === 'orders' && (
          <div className={retail?"settings-cards":"settings-cards ops-rules"}>
            <section className="ad-card settings-group">
              <h2>{translate("Home service")}</h2>
              <Switch label={translate("Home pickup and delivery")} checked={draft.home_delivery}
                hint={retail ? translate("Accept bookings from registered customers. Manage individual access in Customers.") :
                  translate("Show booking and saved addresses to approved students on this campus.")}
                onChange={v=>setDraft({...draft,home_delivery:v})}/>
              {retail && draft.home_delivery && <Switch label={translate("Selected customers only")} checked={draft.delivery_selected_only}
                hint={translate("Only customers you explicitly allow in their profile can book.")}
                onChange={v=>setDraft({...draft,delivery_selected_only:v})}/>}
              <small className="muted">{translate("Switching off hides booking and addresses. Staff can still finish existing requests.")}</small>
            </section>
            {retail && <section className="ad-card settings-group"><h2>Customer support</h2>
              <Switch checked={draft.retail_support} onChange={v=>setDraft({...draft,retail_support:v})}
                label="Allow counter staff to reset passwords and hold or restore accounts"
                hint="When off, staff can still send a support request to the office. Only admins can delete accounts."/>
            </section>}
            {!retail && <><section className="ad-card settings-group">
              <h2>{translate("Each order")}</h2>
              <div className="field-grid">
                <Field label={translate("Free kg per order")} hint={translate("For hostelers with a valid plan")}><input type="number" step="0.5" min="0.5" value={draft.max_kg_per_order} onChange={num('max_kg_per_order')} /></Field>
                <Field label={translate("Orders in progress per student")} hint={translate("0 = no limit")}><input type="number" min="0" value={draft.max_active_orders} onChange={num('max_active_orders')} /></Field>
              </div>
            </section>
            <section className="ad-card settings-group">
              <h2>{translate("Monthly Allowance")}</h2>
              <div className="field-grid">
                <Field label={translate("Free kg per month")} hint={translate("0 = no monthly limit")}><input type="number" step="0.5" min="0" value={draft.monthly_kg_limit} onChange={num('monthly_kg_limit')} /></Field>
                <Field label={translate("Free orders per month")} hint={translate("0 = no limit")}><input type="number" min="0" value={draft.monthly_order_limit} onChange={num('monthly_order_limit')} /></Field>
              </div>
            </section>
            <section className="ad-card settings-group">
              <h2>{translate("Over the free limit")}</h2>
              <Switch checked={draft.allow_paid_extra} onChange={v => setDraft({ ...draft, allow_paid_extra: v })} label={translate("Let students pay for extra kg")} hint={translate("The counter offers two choices: take clothes back, or charge for the extra kg. Off = only take clothes back.")} />
              {draft.allow_paid_extra && <Field label={translate("Price per extra kg (₹)")}><input type="number" min="0" value={draft.extra_rate_per_kg} onChange={num('extra_rate_per_kg')} /></Field>}
            </section>
            </>}<section className="ad-card settings-group">
              <h2>{retail?translate("Customer confirmation"):translate("2-Sided Verification")}</h2>
              <p className="muted small">{translate("The app shows a six-digit code that staff type at the counter. Each confirmation records the statement, time and staff member.")}</p>
              <Switch checked={draft.sign_dropoff} onChange={v => setDraft({ ...draft, sign_dropoff: v })} label={retail?translate("Registered customer confirms drop-off with a code"):translate("Student confirms every drop-off with a code")}
                hint={translate("The account holder reads the code from their phone. They can report a problem on the same screen.")}  />
              <Switch checked={draft.sign_pickup} onChange={v => setDraft({ ...draft, sign_pickup: v })} label={retail?translate("Ask registered customers for a pickup code"):translate("No hand-over without the student’s code")}
                hint={retail ? translate("Staff confirm pickup for unregistered customers at the counter.") : translate("Staff enter the code after counting the clothes back.")} />
            </section>
            {retail && <section className="ad-card settings-group">
              <h2>{translate("Customer sign-in")}</h2>
              <MailStatus />
              <Switch checked={draft.student_email_otp} onChange={v=>setDraft({...draft,student_email_otp:v})}
                label={translate("Email codes for new accounts and devices")}/>
            </section>}
            <section className="ad-card settings-group">
              <h2>{translate("Express")}</h2>
              <Switch checked={draft.express_enabled} onChange={v => setDraft({ ...draft, express_enabled: v })} label={translate("Offer express service")} hint={translate("Ready sooner for a fixed fee")} />
              {draft.express_enabled && (
                <div className="field-grid">
                  <Field label={translate("Express fee per order (₹)")}><input type="number" min="0" value={draft.express_fee} onChange={num('express_fee')} /></Field>
                  <Field label={translate("Express ready after (days)")} hint={translate("0 = same day")}><input type="number" min="0" max="14" value={draft.express_ready_after_days} onChange={num('express_ready_after_days')} /></Field>
                </div>
              )}
            </section>
          </div>
        )}

        {tab === 'timings' && (
          <div className="settings-cards">
            <section className="ad-card settings-group">
              <h2>{retail?'Outlet hours':'Campus opening hours'}</h2>
              {draft.counter_availability && <p>
                <b className={'ops-tag '+(draft.counter_availability.open?'success':'')}>
                  {draft.counter_availability.paused?'Workspace paused':
                    draft.counter_availability.scheduled||draft.counter_availability.override
                      ?(draft.counter_availability.open?'Open now':'Closed now'):'Weekly hours not configured'}
                </b>
                {draft.counter_availability.opensAt&&<small className="muted"> Reopens {new Date(draft.counter_availability.opensAt).toLocaleString(uiLocale(),{
                  timeZone:draft.counter_availability.timezone,dateStyle:'medium',timeStyle:'short',
                })}</small>}
              </p>}
              <p className="muted small">Times use this location’s time zone. The hours are shown to customers and apply to new home pickup bookings.</p>
              {!retail&&<Switch checked={draft.store_hours_enabled} onChange={store_hours_enabled=>setDraft({...draft,store_hours_enabled})}
                label="Use scheduled opening hours"/>}
              {(retail||draft.store_hours_enabled)&&<>
                <div className="field-grid">
                  <Field label="Opens"><input type="time" required value={draft.store_open} onChange={text('store_open')}/></Field>
                  <Field label="Closes"><input type="time" required value={draft.store_close} onChange={text('store_close')}/></Field>
                </div>
                <p className="muted small">Use the same opening and closing time for 24-hour service on selected days.</p>
                <div role="group" aria-label="Working days" className="btn-pair">
                  {weekdays.map((day,i)=>{
                    const n=i+1, enabled=draft.store_days.includes(n);
                    return <Button key={day} type="button" aria-pressed={enabled} tone={enabled?'primary':'quiet'}
                      onClick={()=>setDraft({...draft,store_days:enabled?draft.store_days.filter(d=>d!==n):[...draft.store_days,n]})}>{day}</Button>;
                  })}
                </div>
              </>}
              <Field label="Open or closed override">
                <select value={draft.store_override?.state??'SCHEDULE'} onChange={event=>{
                  const state=event.target.value as 'SCHEDULE'|CounterOverride['state'];
                  setDraft({...draft,store_override:state==='SCHEDULE'?null:{
                    state,until:new Date(Date.now()+2*3600000).toISOString(),
                  }});
                }}>
                  <option value="SCHEDULE">Follow weekly schedule</option>
                  <option value="OPEN">Temporarily open</option>
                  <option value="CLOSED">Temporarily closed</option>
                </select>
              </Field>
              {draft.store_override&&<Field label="Override ends" hint="Set the end time in this device’s local time.">
                <input type="datetime-local" required value={localDateTimeField(draft.store_override.until)}
                  onChange={event=>setDraft({...draft,store_override:{state:draft.store_override!.state,
                    until:event.target.value?new Date(event.target.value).toISOString():'',}})}/>
              </Field>}
            </section>
            {!retail && <section className="ad-card settings-group">
              <h2>{translate("Counter hours")}</h2>
              <p className="muted small">{translate("Shown to students on their phones. Times are campus time.")}</p>
              <div className="field-grid">
                <Field label={translate("Give laundry from")}><input type="time" value={draft.dropoff_from} onChange={text('dropoff_from')} /></Field>
                <Field label={translate("Give laundry till")}><input type="time" value={draft.dropoff_to} onChange={text('dropoff_to')} /></Field>
                <Field label={translate("Collect from")}><input type="time" value={draft.pickup_from} onChange={text('pickup_from')} /></Field>
                <Field label={translate("Collect till")}><input type="time" value={draft.pickup_to} onChange={text('pickup_to')} /></Field>
              </div>
              <Field label={translate("Days the counter is open (text)")} hint={translate("Shown on the sign-in page and in student Help")}><input value={draft.counter_hours} onChange={text('counter_hours')} placeholder={translate("e.g. Mon–Sat")} /></Field>
            </section>}
            <PickupSettings scheduled={retail||draft.store_hours_enabled} value={draft.pickup_schedule} onChange={pickup_schedule=>setDraft({...draft,pickup_schedule})}/>
            <section className="ad-card settings-group">
              <h2>{translate("When laundry is ready")}</h2>
              <Field label={translate("Ready after (days)")} hint={retail?"Ready at opening time on the next applicable working day.":translate("Counted from the day it is given in; ready at the start of collection hours.")}>
                <input type="number" min="0" max="14" value={draft.ready_after_days} onChange={num('ready_after_days')} />
              </Field>
              {!retail && <p className="example-line"><Icon name="clock" size={16} />{example}</p>}
            </section>
            <section className="ad-card settings-group">
              <h2>{translate("Automatic status")}</h2>
              <Switch checked={draft.auto_status} onChange={v => setDraft({ ...draft, auto_status: v })} label={translate("Move orders along automatically")}
                hint={translate("Received → Washing after the hours below, and Washing → Ready at the ready time. Students are told when it is ready. Staff can still change a status by hand.")} />
              {draft.auto_status && <Field label={translate("Show “Washing” after (hours)")}><input type="number" min="1" max="168" value={draft.auto_washing_hours} onChange={num('auto_washing_hours')} /></Field>}
            </section>
          </div>
        )}

        {tab === 'students' && (
          <div className="settings-cards">
            <section className="ad-card settings-group">
              <h2>{translate("Cooldown between orders")}</h2>
              <p className="muted small">{translate("Starts when an order is placed. Staff cannot take another order from that student until the cooldown ends. Cancelled orders do not count.")}</p>
              <div className="field-grid">
                <Field label={translate("Cooldown duration")} hint={translate("Enter 0 to turn cooldown off.")}>
                  <input type="number" min="0" step="1" value={draft.student_cooldown.duration}
                    onChange={e => setDraft({ ...draft, student_cooldown: { ...draft.student_cooldown, duration: Number(e.target.value) } })} />
                </Field>
                <Field label={translate("Cooldown unit")}>
                  <select value={draft.student_cooldown.unit} onChange={e => setDraft({ ...draft,
                    student_cooldown: { ...draft.student_cooldown, unit: e.target.value === 'DAYS' ? 'DAYS' : 'HOURS' },
                  })}><option value="HOURS">{translate("Hours")}</option><option value="DAYS">{translate("Days")}</option></select>
                </Field>
              </div>
            </section>
            <SemesterPlans settings={draft} today={today} change={setDraft}/>
            <section className="ad-card settings-group">
              <h2>{translate("Student sign-in")}</h2>
              <MailStatus />
              <Switch checked={draft.student_email_otp} onChange={v => setDraft({ ...draft, student_email_otp: v })} label={translate("Email code on a new phone or browser")}
                hint={translate("Students type a 6-digit code sent to their university email the first time they sign in on a device.")} />
              <Field label={translate("University email domain")} hint={translate("Only addresses ending with this are accepted, e.g. university.edu.in. Recommended.")}>
                <input value={draft.student_email_domain} onChange={text('student_email_domain')} placeholder={translate("university.edu.in")} autoCapitalize="none" />
              </Field>
            </section>
          </div>
        )}

        {tab === 'orderno' && (
          <OrderNoStyle f={draft.order_no_format} saved={s.data!.order_no_format} onChange={order_no_format => setDraft({ ...draft, order_no_format })} />
        )}

        {tab === 'cards' && (
          <CardSeries series={draft.card_series} orderFormat={draft.order_no_format} onChange={card_series => setDraft({ ...draft, card_series })}
            required={draft.card_required} onRequired={v => setDraft({ ...draft, card_required: v })} />
        )}

        {tab !== 'laundry' && (
          <HeaderContent>
            {error && <ErrorNote error={error} />}
            <span>{dirty ? translate("You have unsaved changes.") : translate("All changes saved.")}</span>
            <Button type="button" tone="plain" disabled={!dirty} onClick={() => { setDraft(s.data!); setError(''); }}>{translate("Undo")}</Button>
            <Button type="submit" form="workspace-rules" tone="primary" busy={busy} disabled={!dirty}><SymbolIcon name="save"/>Save Rules</Button>
          </HeaderContent>
        )}
      </form>

      {tab === 'laundry' && <LaundryOffices />}
      {tab === 'students' && <Hostels />}
    </div>
  );
}

function SemesterPlans({settings,today,change}:{settings:Settings;today:string;change:(next:Settings)=>void}){
  const plans=settings.semester_plans??[];
  const expired=!!settings.semester_end && settings.semester_end<today;
  const start=expired?'':settings.semester_start, end=expired?'':settings.semester_end;
  const pick=(from:string,until:string)=>change({...settings,semester_start:from,semester_end:until});
  const selected=(p:typeof plans[number])=>p.from===start&&p.until===end;
  const [deleting,setDeleting]=useState('');
  const remove=(p:typeof plans[number])=>{
    const rest=plans.filter(row=>row!==p);
    change({...settings,semester_plans:rest,...(selected(p)?{semester_start:'',semester_end:''}:{})});
    setDeleting('');
  };
  return <section className="ad-card settings-group">
    <h2>Hostel plans</h2>
    <div className="field-grid">
      <Field label="Semester starts"><input type="date" value={start} required={!!end} max={end||undefined} onChange={e=>pick(e.target.value,end)}/></Field>
      <Field label="Semester ends"><input type="date" value={end} min={start>today?start:today} required={!!start} onChange={e=>pick(start,e.target.value)}/></Field>
    </div>
    <p className="muted small">Save rules to add these dates and use them for new approvals. Existing student dates stay unchanged.</p>
    <div className="semester-list" aria-label="Saved hostel plans">
      {!plans.length && <p className="small muted">{expired?'Plan expired. New approvals pay normal rates until a new plan is set.':'No saved plans. Without dates, hostel benefits have no end date.'}</p>}
      {plans.map(p=>{
        const key=p.from+p.until, label=when(p.from+'T12:00:00','date')+' – '+when(p.until+'T12:00:00','date');
        return <div key={key} className="semester-item">
          <b>{label}</b>
          {deleting===key?<><p>Delete this plan?{selected(p)?' Without replacement dates, new approvals will have no end date.':''}</p>
            <Button size="sm" type="button" onClick={()=>setDeleting('')}>Cancel</Button>
            <Button size="sm" tone="danger" type="button" onClick={()=>remove(p)}>Confirm delete</Button></>:<>
            {selected(p)?<span className="small">Selected for new approvals</span>:
              <Button size="sm" type="button" onClick={()=>pick(p.from,p.until)}>Use plan</Button>}
            <Button size="sm" type="button" tone="danger" aria-label={'Delete plan '+label} onClick={()=>setDeleting(key)}>Delete</Button>
          </>}
        </div>;
      })}
    </div>
  </section>;
}

function Hostels() {
  const list=useLoad(()=>api<{rows:Hostel[]}>('/admin/hostels'),[]);
  const [name,setName]=useState('');
  const [search,setSearch]=useState('');
  const [edit,setEdit]=useState<Hostel|null>(null);
  const [selected,setSelected]=useState<Hostel|null>(null);
  function rename(h:Hostel) {
    setSelected(null);
    setEdit(h);
    setName(h.name);
  }
  const {busy,error,submit}=useFormAction();
  const rows=(list.data?.rows??[]).filter(h=>h.name.toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a,b)=>Number(b.active)-Number(a.active)||a.name.localeCompare(b.name,undefined,{numeric:true}));
  const save=async(e:FormEvent)=>{
    e.preventDefault();
    const r=await submit(()=>edit?api('/admin/hostels/'+edit.id,{method:'PATCH',body:{name:name.trim()}}):
      api('/admin/hostels',{body:{name:name.trim()}}),edit?'Hostel renamed':'Hostel added');
    if(r){setName('');setEdit(null);setSearch('');await list.reload();}
  };
  const toggle=async(h:Hostel)=>{
    if(await submit(()=>api('/admin/hostels/'+h.id,{method:'PATCH',body:{active:!h.active}})))await list.reload();
  };
  return <section className="ad-card settings-group hostels">
    <div className="row-between"><h2>Hostels · {rows.length}</h2>
      <input className="filter-input" type="search" aria-label="Search hostels" placeholder="Search hostels" value={search} onChange={e=>setSearch(e.target.value)}/>
    </div>
    <p className="muted small">Hidden hostels are unavailable at registration. Existing students and orders are kept.</p>
    <form className="find-row" onSubmit={save}>
      <input key={edit?.id} autoFocus={!!edit} maxLength={40} value={name} onChange={e=>setName(e.target.value)}
        placeholder="New hostel name" aria-label={edit?'Rename hostel':'New hostel name'}/>
      {edit&&<Button type="button" size="sm" onClick={()=>{setEdit(null);setName('')}}>Cancel</Button>}
      <Button size="sm" tone="primary" busy={busy} disabled={!name.trim()}>{edit?'Save':'Add'}</Button>
    </form>
    {error&&<ErrorNote error={error}/>}
    {list.error?<ErrorNote error={list.error} retry={list.reload}/>:!list.data?<Loading/>:
      <div className="campus-table hostel-panel" tabIndex={0} aria-label="Hostel directory">
        <AdminTable selectable={false} headers={<><th>Hostel</th><th>Active students</th><th>Actions</th></>}>
        {rows.map(h=><tr key={h.id} onClick={()=>setSelected(h)}>
          <td><b>{h.name}</b>{!h.active&&<small>Hidden</small>}</td><td>{h.students??0}</td>
          <td><Button size="sm" tone="plain" icon="edit" disabled={busy} aria-label={'Rename '+h.name} onClick={()=>rename(h)}/>
            <Button size="sm" disabled={busy} onClick={()=>toggle(h)}>{h.active?'Hide':'Show'}</Button></td>
        </tr>)}</AdminTable>
        {!rows.length&&<p className="muted">No matching hostels</p>}
      </div>}
    {selected && <Sheet title={selected.name} size="sm" onClose={()=>setSelected(null)}>
      <div className="stack">
        <dl className="facts">
          <div><dt>Active students</dt><dd>{selected.students ?? 0}</dd></div>
          <div><dt>Student registration</dt><dd>{selected.active ? 'Visible' : 'Hidden'}</dd></div>
        </dl>
        <div className="btn-pair">
          <Button icon="edit" disabled={busy} onClick={()=>rename(selected)}>Rename</Button>
          <Button disabled={busy} onClick={()=>{setSelected(null);void toggle(selected)}}>{selected.active?'Hide':'Show'}</Button>
        </div>
      </div>
    </Sheet>}
  </section>;
}

/* --------------------------------------------------------------- activity */

type ActivityRow = { id: number; action: string; entity: string | null; entity_id: string | null; detail: string | null; created_at: string; actor_name: string | null; actor_role: string | null };

/** Every recorded action, newest first, 100 per page. The first page refreshes itself, so new entries appear on top. */
function Activity() {
  const [q, setQ] = useState('');
  const tableView=useTableView('activity');
  const grid = useGrid('activity', [q,tableView.query]);
  const page = grid.page;
  const qs=new URLSearchParams({limit:String(grid.size),offset:String(grid.offset),q,...(tableView.query?{columns:tableView.query}:{})});
  const list = useLoad(() => api<{ rows: ActivityRow[]; total: number }>(`/admin/activity?${qs}`), [qs.toString()], { every: page === 0 ? 15_000 : undefined });
  const total = list.data?.total ?? 0;
  return (
    <div className="stack">
      <div className="filters">
        <input className="grow" value={q} onChange={e => setQ(e.target.value)} placeholder={translate("Search by order no., ID card, person or action")} aria-label={translate("Search activity")} />
        <HeaderContent><span className="ops-tag success">{page===0?'● Live · ':''}{total} events</span></HeaderContent>
      </div>
      <HeaderContent info><p className="muted">Every important action is recorded here, with who did it and when. Records cannot be edited.</p></HeaderContent>
      {!list.data ? (list.error ? <ErrorNote error={list.error} retry={list.reload} /> : <Loading />) : (
        <GridFrame grid={grid} total={total} shown={list.data.rows.length} scrollLabel={translate("Activity log")}>
          <AdminTable className="ledger fit activity-table" detailTitle="Activity details" key={q+tableView.query} tableView={tableView} serverColumns total={total} offset={grid.offset} loading={list.loading} headers={<><th className="num">#</th><th>{translate("When")}</th><th>{translate("Who")}</th><th>{translate("What")}</th><th>{translate("Details")}</th></>}>
              {list.data.rows.map(a => (
                <tr key={a.id}>
                  <td className="num muted">{a.id}</td>
                  <td className="nowrap">{when(a.created_at)}<small>{ago(a.created_at)}</small></td>
                  <td>{a.actor_name ?? translate("System")}<small>{a.actor_role === 'STUDENT' ? translate("Student") : a.actor_role === 'ADMIN' ? translate("Admin") : a.actor_role ? translate("Staff") : translate("Automatic")}</small></td>
                  <td><b>{actionText(a.action)}</b> {a.entity_id && <span className="ord">{a.entity_id}</span>}</td>
                  <td className="detail"><span className="table-brief">{a.detail||"–"}</span></td>
                </tr>
              ))}
            </AdminTable>
        </GridFrame>
      )}
    </div>
  );
}

/* ------------------------------------------------------- services & prices */

type PayProfile = {upi_id:string;upi_name:string;gst_rate:number;pay_before_pickup:boolean;hasQr:boolean};
type MasterRow = {place:Place;services:Service[];payment:PayProfile};
type ServiceGroup = {service:Service;ids:number[]};

function WorkspaceTargets({places,ids,set}:{places:Place[];ids:number[];set:(ids:number[])=>void}){
  const [q,search]=useState('');
  const input=useRef<HTMLInputElement>(null);
  const panel=useRef<HTMLDetailsElement>(null);
  const options=places.filter(w=>[w.name,w.code,w.address,w.kind].join(' ').toLowerCase().includes(q.trim().toLowerCase()));
  const selected=places.filter(w=>ids.includes(w.id));
  const remove=(id:number)=>set(ids.filter(i=>i!==id));
  return <div className="master-targets">
    <details ref={panel} onToggle={e=>{if(e.currentTarget.open) input.current?.focus();else search('');}}
      onKeyDown={e=>{
        if(e.key==='Escape' && panel.current?.open){
          e.stopPropagation();e.preventDefault();panel.current.open=false;panel.current.querySelector('summary')?.focus();
        }
      }}>
      <summary><b>Workspaces</b><span aria-live="polite">{ids.length} selected</span><Icon name="next" size={17}/></summary>
      <div className="master-options">
        <label className="master-search"><Icon name="search" size={18}/>
          <input ref={input} type="search" aria-label="Search workspaces" placeholder="Search by name, code or address" value={q}
            onKeyDown={e=>{if(e.key==='Enter') e.preventDefault();}} onChange={e=>search(e.target.value)}/>
        </label>
        <div className="row-between">
          <button className="link-btn" type="button" disabled={!options.length} onClick={()=>set([...new Set([...ids,...options.map(w=>w.id)])])}>Select all shown</button>
          <button type="button" className="link-btn" disabled={!ids.length} onClick={()=>set([])}>Clear all</button>
        </div>
        <div className="master-choices">
          {options.map(w=><label key={w.id}><input type="checkbox" checked={ids.includes(w.id)} onChange={e=>e.target.checked?set([...ids,w.id]):remove(w.id)}/>
            <span><b>{w.name}</b><small>{w.code} · {w.kind==='RETAIL'?'Retail outlet':'Campus'}{w.address?' · '+w.address:''}</small></span></label>)}
          {!options.length && <p role="status">No matching workspaces</p>}
        </div>
      </div>
    </details>
    {!!selected.length && <div className="master-chips">
      {selected.map(w=><button key={w.id} title={w.name} type="button" aria-label={'Deselect '+w.name+' · '+w.code} onClick={()=>remove(w.id)}>{w.code}<Icon name="x" size={14}/></button>)}
    </div>}
  </div>;
}

function DeleteMaster({rows,service,done}:{rows:MasterRow[];service?:Service;done:()=>void}){
  const [open,show]=useState(false);
  const [ids,setIds]=useState<number[]>([]);
  const {busy,error,submit}=useFormAction();
  const place=rows[0].place;
  const label=service?'Delete service':'Delete payment method';
  const close=()=>{if(!busy) show(false);};
  const remove=async()=>{
    const assignments=service?rows.filter(r=>ids.includes(r.place.id)).map(r=>({
      workspace:r.place.id,service:r.services.find(s=>s.name===service.name)!.id
    })):[];
    const ok=await submit(()=>service?
      api('/admin/master/services',{method:'DELETE',body:{assignments}}):
      api('/admin/master/payments/'+place.id,{method:'DELETE'}),
      service?'Service deleted':'Payment method deleted');
    if(ok){show(false);done();}
  };
  return <>
    <Button size="sm" tone="danger" icon="trash" onClick={()=>{setIds(rows.length===1?[place.id]:[]);show(true);}}>Delete</Button>
    {open && <Sheet title={label} onClose={close} footer={<>
      <Button disabled={busy} onClick={close}>Cancel</Button>
      <Button tone="danger" busy={busy} disabled={!ids.length} onClick={remove}>{label}</Button>
    </>}>
      <div className="stack">
        {service?<><p>Delete <b>{service.name}</b> from {rows.length===1?<b>{place.name} · {place.code}</b>:'the selected locations'}? Existing orders and invoices will stay unchanged.</p>
          {rows.length>1 && <WorkspaceTargets places={rows.map(r=>r.place)} ids={ids} set={setIds}/>}</>:
          <p>Remove the UPI ID, payee name and QR code for <b>{place.name} · {place.code}</b>? GST, pickup rules and past payments will stay unchanged.</p>}
        {error && <ErrorNote error={error}/>}
      </div>
    </Sheet>}
  </>;
}

function Master({payments,base,subpath}:{payments:boolean;base:string;subpath:string}){
  const {can}=useEmployee();
  const data=useLoad(()=>api<{rows:MasterRow[]}>('/admin/master/'+(payments?'payments':'services')),[]);
  const rows=data.data?.rows||[];
  const places=rows.map(r=>r.place);
  const [search,setSearch]=useState('');
  const close=()=>window.location.replace(base);
  const done=()=>{invalidatePaymentInfo();if(subpath) close();else void data.reload();};
  const groups=new Map<string,ServiceGroup>();
  if(!payments) for(const row of rows) for(const service of row.services){
    const {id,...fields}=service;
    const key=JSON.stringify(fields);
    if(!groups.has(key)) groups.set(key,{service,ids:[]});
    groups.get(key)!.ids.push(row.place.id);
  }
  const matches=(...strings:unknown[])=>strings.join(' ').toLowerCase().includes(search.trim().toLowerCase());
  const filtered=payments?rows.filter(r=>matches(r.place.name,r.place.code,r.place.address,r.payment.upi_id,r.payment.upi_name)):[];
  const services=[...groups.values()].filter(g=>matches(g.service.name,...places.filter(p=>g.ids.includes(p.id)).flatMap(p=>[p.name,p.code,p.address])));
  if(data.error) return <ErrorNote error={data.error} retry={data.reload}/>;
  if(!data.data) return <Loading/>;
  if(subpath){
    if (!payments && subpath==='import' && can('create','edit')) return <ServiceImport close={close} onDone={done}/>;
    if (!payments && subpath==='new' && can('create','edit')) return <div className="stack">
      <div><Button icon="download" onClick={()=>{window.location.hash=base+'/import';}}>Import services</Button></div>
      <ServiceForm group={null} rows={rows} close={close} onDone={done}/>
    </div>;
    const payment=payments && rows.find(r=>subpath==='edit/'+r.place.id);
    if(payment && can('edit')) return <MasterPayment row={payment} places={places} done={done} close={close}/>;
    const group=services.find(g=>subpath==='edit/'+g.service.id);
    if(group && can('edit')) return <ServiceForm group={group} rows={rows} close={close} onDone={done}/>;
    return <ErrorNote error="This entry is unavailable. Return to the list to choose another." retry={close}/>;
  }
  return <section className="ad-card stack master">
    <HeaderContent info><p className="muted">{payments?'Apply GST, UPI and collection rules to one or more locations.':'Matching services and rates are grouped across your workspaces.'}</p></HeaderContent><HeaderContent>
      {!payments && can('create','edit') && <div className="btn-pair">
        <Button icon="download" onClick={()=>{window.location.hash=base+'/import';}}>Import services</Button>
        <Button icon="plus" tone="primary" onClick={()=>{window.location.hash=base+'/new';}}>Add service</Button>
      </div>}
    </HeaderContent>
    <input className="filter-input" type="search" aria-label="Search master list" value={search} onChange={e=>setSearch(e.target.value)} placeholder={payments?'Search location or UPI ID':'Search service or location'}/>
    <div>
      {payments?filtered.map(r=><div key={r.place.id} className="master-entry">
        <div><b>{r.place.name} · {r.place.code}</b><small>{r.place.address || (r.place.kind==='CAMPUS'?'Campus':'Retail outlet')}</small></div>
        <div>{r.payment.upi_id||r.payment.upi_name||(r.payment.hasQr?'UPI':'No payment method')}{r.payment.hasQr?' · QR uploaded':''}<small>GST {r.payment.gst_rate}% · {r.payment.pay_before_pickup?'Pay before pickup':'Payment can follow pickup'}</small></div>
        <div className="master-actions">
          {can('edit') && <Button size="sm" onClick={()=>{window.location.hash=base+'/edit/'+r.place.id;}}>Edit & assign</Button>}
          {can('delete') && !!(r.payment.hasQr || r.payment.upi_id || r.payment.upi_name) && <DeleteMaster rows={[r]} done={done}/>}
        </div>
      </div>):<div className="ledger-wrap"><AdminTable viewId="services" className="ledger fit service-ledger" selectable={false}
        headers={<><th>Service</th><th>Standard rate</th><th>Hostel rate</th><th className="num">Workspaces</th><th className="num">Items</th><th>Actions</th></>}>
        {services.map(({service:s,ids})=><tr key={s.id} onClick={can('edit')?()=>{window.location.hash=base+'/edit/'+s.id;}:undefined}>
          <td><b>{s.name}</b>{!s.active&&<small>Hidden</small>}</td>
          <td data-value={s.rate}>{rupees(s.rate)} / {s.unit==='KG'?'kg':'piece'}</td>
          <td data-value={s.hosteler_rate}>{places.some(w=>ids.includes(w.id)&&w.kind==='CAMPUS')?
            <>{rupees(s.hosteler_rate)}{s.uses_allowance&&<small>Free kg apply</small>}</>:'–'}</td>
          <td className="num">{ids.length}</td>
          <td className="num">{s.garment_rates?.length??0}</td>
          <td><div className="master-actions">
            {can('edit') && <Button size="sm" onClick={()=>{window.location.hash=base+'/edit/'+s.id;}}>Edit &amp; assign</Button>}
            {can('delete') && <DeleteMaster rows={rows.filter(r=>ids.includes(r.place.id))} service={s} done={done}/>}
          </div></td>
        </tr>)}
      </AdminTable></div>}
      {!(payments?filtered:services).length && <p>No matching entries.</p>}
    </div>
  </section>;
}

function MasterPayment({row,places,done,close}:{row:MasterRow;places:Place[];done:()=>void;close:()=>void}){
  const [ids,setIds]=useState([row.place.id]);
  const [f,set]=useState(row.payment);
  const [qr,setQr]=useState('keep');
  const [file,setFile]=useState<File>();
  const [preview,setPreview]=useState('');
  const {busy,error,submit}=useFormAction();
  useEffect(()=>{
    if(!row.payment.hasQr) return;
    let live=true,url='';
    api<Blob>('/upi-qr',{workspace:String(row.place.id),as:'blob'}).then(blob=>{
      if(live){url=URL.createObjectURL(blob);setPreview(url);}
    }).catch(()=>{});
    return ()=>{live=false;if(url) URL.revokeObjectURL(url);};
  },[row]);
  return <form className="master-editor stack" onSubmit={async e=>{
    e.preventDefault();
    if(!window.confirm('Apply these payment settings to '+places.filter(p=>ids.includes(p.id)).map(p=>p.code).join(', ')+'?')) return;
    const form=new FormData();
    form.append('settings',JSON.stringify({...f,qr,source:row.place.id,workspaces:ids}));
    if(qr==='upload'&&file) form.append('qr',file);
    if(await submit(()=>api('/admin/master/payments',{method:'PUT',form}),'Payment settings saved')) done();
  }}>
    <section className="ad-card stack">
      <h2>Billing & collection</h2>
      <p className="small muted">Starting with the settings for <b>{row.place.name} · {row.place.code}</b>. Choose where to apply changes below.</p>
      <div className="master-fields">
        <Field label="Invoice GST rate (%)"><input required type="number" min="0" max="100" step=".01" value={f.gst_rate} onChange={e=>set({...f,gst_rate:Number(e.target.value)})}/></Field>
        <Switch label="Payment needed before pickup" checked={f.pay_before_pickup} onChange={v=>set({...f,pay_before_pickup:v})}/>
      </div>
    </section>
    <section className="ad-card stack">
      <h2>UPI details</h2>
      <div className="master-fields">
        <Field label="UPI ID"><input maxLength={80} placeholder="name@bank" value={f.upi_id} onChange={e=>set({...f,upi_id:e.target.value})}/></Field>
        <Field label="Name shown in UPI apps"><input maxLength={80} value={f.upi_name} onChange={e=>set({...f,upi_name:e.target.value})}/></Field>
      </div>
      <div className="master-qr">
        {preview && <figure><img src={preview} alt="Current payment QR" width={112}/><figcaption>{row.place.code}</figcaption></figure>}
        <div className="stack">
          <Field label="UPI QR code"><select value={qr} onChange={e=>setQr(e.target.value)}>
            <option value="keep">Keep each location’s QR</option>
            {row.payment.hasQr && <option value="copy">Use this QR at selected locations</option>}
            <option value="upload">Upload a new QR</option><option value="remove">Remove uploaded QR</option>
          </select></Field>
          {qr==='upload'&&<Field label="New QR image" hint="PNG, JPEG or WebP up to 5 MB"><input required type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>setFile(e.target.files?.[0])}/></Field>}
        </div>
      </div>
    </section>
    <section className="ad-card stack">
      <h2>Apply payment settings</h2>
      <WorkspaceTargets places={places} ids={ids} set={setIds}/>
    </section>
    {error&&<ErrorNote error={error}/>}
    <div className="master-save">
      <Button type="button" disabled={busy} onClick={close}>Cancel</Button>
      <Button type="submit" tone="primary" busy={busy} disabled={!ids.length}>Save payments</Button>
    </div>
  </form>;
}

function ServiceForm({group,rows,close,onDone}:{group:ServiceGroup|null;rows:MasterRow[];close:()=>void;onDone:()=>void}){
  const s=group?.service;
  const [ids,setIds]=useState(group?.ids??[]);
  const [unassign,setUnassign]=useState(false);
  const {can}=useEmployee();
  const places=rows.map(r=>r.place);
  const retail=ids.length>0 && !places.some(p=>ids.includes(p.id)&&p.kind==='CAMPUS');
  const [f, setF] = useState({ name: s?.name ?? '', unit: s?.unit ?? 'PIECE' as 'KG' | 'PIECE', rate: String(s?.rate ?? ''), hosteler_rate: String(s?.hosteler_rate ?? ''), uses_allowance: !!s?.uses_allowance, active: s ? !!s.active : true, sort: String(s?.sort ?? 10) });
  const [garments, setGarments] = useState(() => (s?.garment_rates ?? []).map((g, id) => ({ id, name: g.name, rate: String(g.rate) })));
  const nextGarment = useRef(garments.length);
  const focusGarment = useRef<number | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const formId = useId();
  const { busy, error, submit } = useFormAction();
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const body = { ...f, uses_allowance:f.unit==='KG' && f.uses_allowance, garment_rates:f.unit==='PIECE' ? garments.map(g=>({ name:g.name.trim(),rate:Number(g.rate) })) : [], rate: Number(f.rate || 0), hosteler_rate: Number(f.hosteler_rate || 0), sort: Number(f.sort || 0) };
    const remove=unassign?group?.ids.filter(id=>!ids.includes(id))??[]:[];
    const conflicts=rows.filter(r=>ids.includes(r.place.id)&&!group?.ids.includes(r.place.id)&&r.services.some(v=>v.name.toLowerCase()===(s?.name??body.name).trim().toLowerCase()));
    if(conflicts.length && !window.confirm('Replace the existing service and rates at '+conflicts.map(r=>r.place.code).join(', ')+'?'))return;
    if(remove.length && !window.confirm('Remove this service from '+places.filter(w=>remove.includes(w.id)).map(w=>w.code).join(', ')+'? Past invoices will stay unchanged.'))return;
    if(await submit(()=>api('/admin/master/services',{method:'PUT',body:{workspaces:ids,previous:s?.name,service:body,remove,replace:!!conflicts.length}}),'Service saved'))onDone();
  };
  const addGarment = () => {
    const id = nextGarment.current++;
    focusGarment.current = id;
    setGarments(rows => [...rows, { id, name: '', rate: '' }]);
  };
  const editGarment = (id: number, field: 'name' | 'rate', value: string) =>
    setGarments(rows => rows.map(row => row.id === id ? { ...row, [field]: value } : row));
  return (
    <form id={formId} className="stack master-editor" onSubmit={save}>
      <section className="ad-card stack">
        <h2>Service details</h2>
        <div className="master-fields">
          <Field label={translate("Name")} hint={translate("Shown on the slip, e.g. Dry cleaning, Blanket wash")}><input value={f.name} onChange={e => setF({ ...f, name: e.target.value })} maxLength={40} /></Field>
          <Field label={translate("Order in the list")} hint={translate("Smaller numbers come first")}><input type="number" min="0" max="999" value={f.sort} onChange={e => setF({ ...f, sort: e.target.value })} /></Field>
        </div>
        <Switch checked={f.active} onChange={v => setF({ ...f, active: v })} label={translate("Offered at the counter")} hint={translate("Switch off to hide the service from new orders.")} />
      </section>
      <section className="ad-card stack">
        <h2>Pricing</h2>
        <Segmented label={translate("Charged")} value={f.unit} onChange={unit => setF({ ...f, unit })} options={[{ value: 'KG', label: 'Per kg' }, { value: 'PIECE', label: 'Per piece' }]} />
        <div className="field-row">
          {!retail && <Field label={translate("Hosteler price (₹)")}><input type="number" min="0" step="0.5" value={f.hosteler_rate} onChange={e => setF({ ...f, hosteler_rate: e.target.value })} /></Field>}
          <Field label={translate("Normal price (₹)")}><input type="number" min="0" step="0.5" value={f.rate} onChange={e => setF({ ...f, rate: e.target.value })} /></Field>
        </div>
        {f.unit === 'PIECE' && <section className="garment-prices" aria-labelledby={`${formId}-garments`}>
          <div className="garment-prices-head">
            <h3 id={`${formId}-garments`}>{translate("Garment prices")}</h3>
            <p className="muted small">{translate("Set a per-piece price for each garment the counter can select. These prices apply to everyone.")}</p>
          </div>
          {!!garments.length && <>
            <div className="garment-price-row garment-price-labels" aria-hidden="true"><span>{translate("Garment")}</span><span>{translate("Price (₹)")}</span></div>
            <ul className="garment-price-list">
              {garments.map((g, i) => <li key={g.id} className="garment-price-row">
                <input required maxLength={80} value={g.name} placeholder={translate("e.g. Coat")} aria-label={translate("Garment {value1} name", { value1: i + 1 })}
                  onChange={e => editGarment(g.id, 'name', e.target.value)} ref={input => {
                    if (input && focusGarment.current === g.id) { focusGarment.current = null; input.focus(); }
                  }} />
                <input required type="number" inputMode="decimal" min="0" max="100000" step="0.01" value={g.rate} placeholder="0.00"
                  aria-label={translate("Garment {value1} price per piece in rupees", { value1: i + 1 })} onChange={e => editGarment(g.id, 'rate', e.target.value)} />
                <IconButton type="button" icon="x" label={g.name.trim() ? translate("Remove {value1}", { value1: g.name }) : translate("Remove garment")} onClick={() => {
                  setGarments(rows => rows.filter(row => row.id !== g.id));
                  addButton.current?.focus();
                }} />
              </li>)}
            </ul>
          </>}
          <div className="garment-prices-actions">
            <Button ref={addButton} type="button" icon="plus" onClick={addGarment} disabled={garments.length >= 100}>{translate("Add garment")}</Button>
          </div>
        </section>}
        {!retail && f.unit==='KG' && <Switch checked={f.uses_allowance} onChange={v => setF({ ...f, uses_allowance: v })} label={translate("Uses the free kg")} hint={translate("Weight counts toward the per-order and monthly free kg for hostelers")} />}
      </section>
      <section className="ad-card stack">
        <h2>Service availability</h2>
        <WorkspaceTargets places={places} ids={ids} set={setIds}/>
        {group && group.ids.some(id=>!ids.includes(id)) && <div>
          {!unassign && <p className="muted small">Unchecked locations keep their current prices.</p>}
          {can('delete') && <Switch label="Remove service from unchecked previous locations" checked={unassign} onChange={setUnassign}/>}
        </div>}
      </section>
      {error && <ErrorNote error={error} />}
      <div className="master-save">
        <Button type="button" disabled={busy} onClick={close}>{translate("Cancel")}</Button>
        <Button type="submit" tone="primary" busy={busy} disabled={(!ids.length && !unassign) || f.name.trim().length < 2}>{s ? translate("Save service") : translate("Add service")}</Button>
      </div>
    </form>
  );
}

/* ------------------------------------------------------------ Excel import */

type ImportResult = { created: number; updated?: number; restored?: number; reissued?: number; retained?: number; newHostels?: string[]; codes?: ClaimCode[]; accounts?: { name: string; username: string; role: string; tempPassword: string }[] };
type StudentImportStatus = { phase: 'READ' | 'CHECK' | 'SAVE' | 'DONE' | 'FAILED'; processed: number; total: number;
  minutes: number | null; result?: ImportResult; error?: string; errors?: { row: number; message: string }[] };

function trackedImport(key: string, id?: string | null) {
  try {
    if (id === undefined) return sessionStorage.getItem(key);
    if (id === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, id);
  } catch { /* Live progress still works when browser storage is unavailable. */ }
  return null;
}


function CodeList({ codes }: { codes: ClaimCode[] }) {
  const { run } = useAction();
  if (!codes.length) return <p>{translate("No unclaimed accounts.")}</p>;
  const rows = [['ID card no.', 'Name', 'Claim code', 'Expiry'], ...codes.map(c => [c.idCardNo, c.name, c.code, c.expires])];
  const tsv = rows.map(row => row.join('\t')).join('\n');
  const csvCell = (value: string) => '"' + (/^[=+@\-\t\r]/.test(value) ? "'" : '') + value.replaceAll('"', '""') + '"';
  const csv = rows.map(row => row.map(csvCell).join(',')).join('\r\n');
  return <div className="stack">
    <p>{translate("Give each student their own code privately. Save this list before closing.")}</p>
    <div className="ledger-wrap claim-codes"><AdminTable className="mini-table" headers={<>{rows[0].map((col,index) => <th key={col} data-readonly={index===2||undefined}>{col}</th>)}</>}>{codes.map(c => <tr key={c.idCardNo}><td>{c.idCardNo}</td><td>{c.name}</td><td>{c.code}</td><td>{when(c.expires, 'date')}</td></tr>)}</AdminTable></div>
    <div className="btn-pair">
      <Button onClick={() => run(() => navigator.clipboard.writeText(claimCodeClipboardText(rows)), translate("Copied"))}>{translate("Copy")}</Button>
      {codes.length === 1 && (navigator.share
        ? <Button onClick={() => run(() => navigator.share({ text: tsv }))}>{translate("Share")}</Button>
        : <a href={`mailto:?subject=${encodeURIComponent('Your Everjoy claim code')}&body=${encodeURIComponent(tsv)}`}>{translate("Share by email")}</a>)}
      <Button onClick={() => run(() => saveDownload(new Blob([csv], { type: 'text/csv' }), 'claim-codes.csv'))}>{translate("Download")}</Button>
      <Button onClick={() => window.print()}>{translate("Print")}</Button>
    </div>
  </div>;
}

type InviteState = 'SENT' | 'ALREADY_SENT' | 'NO_EMAIL';
type InviteResult = InviteState | { error: string };

function ImportInvitations({ codes, onBusy }: { codes: ClaimCode[]; onBusy: (busy: boolean) => void }) {
  const mail = useLoad(() => api<{ configured: boolean; local: boolean }>('/admin/mail-status'), []);
  const [workspace] = useState(selectedWorkspace);
  const [results, setResults] = useState<Record<string, InviteResult>>({});
  const [busy, setBusy] = useState(false);
  const eligible = codes.filter(c => c.hasEmail);
  const pending = eligible.filter(c => typeof results[c.idCardNo] !== 'string');
  const hasResends = pending.some(c => c.reused);
  const allResends = hasResends && pending.every(c => c.reused);
  const completed = eligible.filter(c => typeof results[c.idCardNo] === 'string');
  const sent = completed.filter(c => results[c.idCardNo] !== 'NO_EMAIL').length;
  const noEmail = codes.length - eligible.length + completed.length - sent;
  const failed = eligible.flatMap(c => {
    const result = results[c.idCardNo];
    return typeof result === 'object' ? [{ ...c, error: result.error }] : [];
  });
  const send = async () => {
    setBusy(true);
    onBusy(true);
    try {
      // Limit simultaneous provider requests while processing large imports in one action.
      let cursor = 0;
      await Promise.all(Array.from({ length: Math.min(pending.length, 4) }, async () => {
        while (cursor < pending.length) {
          const { idCardNo, code, reused } = pending[cursor++];
          let result: InviteResult;
          try {
            result = (await api<{ state: InviteState }>('/admin/students/claim-invite', { workspace, body: { idCardNo, code, resend: !!reused } })).state;
          } catch (error) {
            result = { error: (error as Error).message };
          }
          setResults(current => ({ ...current, [idCardNo]: result }));
        }
      }));
    } finally {
      setBusy(false);
      onBusy(false);
    }
  };
  return <section className="ad-card stack">
    <h2>{translate("Email registration instructions")}</h2>
    <p>{translate("Send each student a private invitation with their claim code and instructions for the website and app.")}</p>
    {mail.error && <ErrorNote error={mail.error} retry={mail.reload} />}
    {mail.data && !mail.data.configured && <p className="muted">{mail.data.local ? translate("Test mode. Invitations go to the test outbox.") : translate("Email sending is unavailable until a verified sender is configured in Render.")}</p>}
    <p role="status">{sent} {mail.data?.local ? translate("in test outbox") : translate("sent")} · {noEmail}{" "}{translate("without an email ·")}{" "}{failed.length}{" "}{translate("failed")}{busy && translate(" · {value1} of {value2} processed", { value1: Object.keys(results).length, value2: eligible.length })}</p>
    {eligible.length > completed.length && <Button tone="primary" icon="megaphone" busy={busy} disabled={!mail.data?.configured && !mail.data?.local} onClick={() => void send()}>
      {failed.length ? translate("Retry failed invitations")
        : allResends ? translate("Resend access code email")
          : hasResends ? translate("Send and resend access codes")
            : translate("Email {value1} {value2}", { value1: pending.length, value2: pending.length === 1 ? 'student' : 'students' })}
    </Button>}
    {failed.length > 0 && <details><summary>{translate("Invitations to review")}</summary><ul className="import-errors">
      {failed.map(c => <li key={c.idCardNo}><b>{c.name}</b>{c.error}</li>)}
    </ul></details>}
  </section>;
}

function ImportSheet({ type, close, onDone }: { type: 'students' | 'staff'; close: () => void; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<{ row: number; message: string }[]>([]);
  const [result, setResult] = useState<ImportResult | null>(null);
  const tpl = useAction();
  const [busy, setBusy] = useState(false);
  const [mailing, setMailing] = useState(false);
  const [error, setError] = useState('');
  const [workspace] = useState(selectedWorkspace);
  const importKey = `ej-student-import:${workspace}`;
  const [jobId, setJobId] = useState(() => type === 'students' ? trackedImport(importKey) : null);
  const [progress, setProgress] = useState<StudentImportStatus | null>(null);
  const [disconnected, setDisconnected] = useState(false);
  const changed = useRef(onDone);
  changed.current = onDone;
  const processing = busy || !!jobId;
  useEffect(() => {
    if (!jobId) return;
    let stopped = false;
    let timer = 0;
    const finish = () => {
      trackedImport(importKey, null);
      setJobId(null);
    };
    const poll = async () => {
      try {
        const next = await api<StudentImportStatus>(`/admin/import/students/jobs/${jobId}`, { workspace });
        if (stopped) return;
        setDisconnected(false);
        setProgress(next);
        if (next.phase === 'DONE' && next.result) {
          setResult(next.result);
          finish();
          changed.current();
          return;
        }
        if (next.phase === 'FAILED') {
          setError(next.error ?? translate("Import failed"));
          setErrors(next.errors ?? []);
          finish();
          return;
        }
      } catch (error) {
        if (stopped) return;
        const err = error as ApiError;
        if (err.status === 404 || err.status === 403 || err.status === 401) {
          setError(err.message);
          finish();
          return;
        }
        setDisconnected(true);
      }
      if (!stopped) timer = window.setTimeout(poll, 1000);
    };
    void poll();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [jobId, importKey, workspace]);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!file || processing) return;
    setErrors([]); setError(''); setBusy(true);
    const form = new FormData();
    form.append('file', file);
    try {
      if (type === 'students') {
        setProgress(null);
        const job = await api<{ id: string }>('/admin/import/students/jobs', { form, workspace });
        trackedImport(importKey, job.id);
        setJobId(job.id);
      } else {
        setResult(await api<ImportResult>('/admin/import/staff', { form, workspace }));
        onDone();
      }
    } catch (err) {
      const ae = err as ApiError;
      setError(ae.message);
      setErrors(ae.details?.errors ?? []);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet title={type === 'students' ? translate("Add students from Excel") : translate("Add staff from Excel")} onClose={() => { if (!mailing && !busy) close(); }} size="md">
      {result ? (
        <div className="stack">
          <p className="import-done"><Icon name="check" size={20} />
            {type === 'students' ? translate("Student import complete") : translate("{value1} created.", { value1: plural(result.created, 'account') })}
          </p>
          {type === 'students' && <ul className="import-counts">
            <li>{translate("Students added: {value1}", { value1: result.created })}</li>
            <li>{translate("Students updated: {value1}", { value1: (result.updated ?? 0) - (result.restored ?? 0) })}</li>
            <li>{translate("Returning students restored: {value1}", { value1: result.restored ?? 0 })}</li>
            <li>{translate("Existing claim codes kept: {value1}", { value1: result.retained ?? 0 })}</li>
            {!!result.reissued && <li>{translate("Claim codes reissued: {value1}", { value1: result.reissued })}</li>}
            {!!result.newHostels?.length && <li>{translate("New hostels: {value1}", { value1: result.newHostels.join(', ') })}</li>}
          </ul>}
          {!!result.codes?.length && <>
            <ImportInvitations codes={result.codes} onBusy={setMailing} />
            <CodeList codes={result.codes} />
          </>}
          {result.accounts && result.accounts.length > 0 && (
            <>
              <p className="muted">{translate("Temporary passwords. Share each one privately; it is shown only now. They choose their own at first sign-in.")}</p>
              <AdminTable className="mini-table" headers={<><th>{translate("Name")}</th><th>{translate("Username")}</th><th>{translate("Role")}</th><th data-readonly>{translate("Temporary password")}</th></>}>{result.accounts.map(a => <tr key={a.username}><td>{a.name}</td><td className="ord">{a.username}</td><td>{a.role === 'ADMIN' ? translate("Admin") : translate("Staff")}</td><td className="ord">{a.tempPassword}</td></tr>)}</AdminTable>
            </>
          )}
          <Button tone="primary" block disabled={mailing} onClick={close}>{translate("Done")}</Button>
        </div>
      ) : type === 'students' && processing ? (
        <div className="stack import-progress" role="status" aria-live="polite">
          <b>{translate(!jobId ? "Uploading spreadsheet" : progress?.phase === 'CHECK' ? "Checking student records" : progress?.phase === 'SAVE' ? "Saving student records" : "Reading spreadsheet")}</b>
          <progress aria-label={translate("Student import progress")} max={progress?.total || 1} value={progress?.total ? progress.processed : undefined} />
          {!!progress?.total && <span>{translate("{value1} of {value2} students processed", { value1: progress.processed, value2: progress.total })}</span>}
          <small>{progress?.minutes == null ? translate("Calculating time remaining") : translate("About {value1} minutes remaining", { value1: Math.max(.1, progress.minutes).toFixed(1) })}</small>
          {disconnected && <span>{translate("Reconnecting to check import progress…")}</span>}
          {jobId && <Button onClick={close}>{translate("Continue in background")}</Button>}
        </div>
      ) : (
        <form className="stack" onSubmit={send}>
          <ol className="how">
            <li>{translate("Download the template. Keep the header row as it is.")}</li>
            <li>{translate("Fill one")}{" "}{type === 'students' ? translate("student") : translate("person")}{" "}{translate("per row")}{type === 'students' ? translate(" (Valid Until = last day of the hostel plan, e.g. 2027-05-31)") : translate(" (Role = STAFF or ADMIN)")}.</li>
            <li>{translate("Upload it here. If any row has a problem, nothing is added and each problem is listed.")}</li>
            {type === 'students' && <li>{translate("Existing IDs keep their accounts. You can resend valid codes to unclaimed students after importing.")}</li>}
          </ol>
          <Button type="button" icon="download" busy={tpl.busy} onClick={() => tpl.run(() => download(`/admin/import/template/${type}`, `everjoy-${type}-import-template.xlsx`), translate("Template downloaded"))}>{translate("Download template")}</Button>
          <Field label={translate("Filled-in file")} hint={translate(".xlsx from Excel or Google Sheets (File → Download → .xlsx)")}>
            <input type="file" accept=".xlsx,.csv" onChange={e => { setFile(e.target.files?.[0] ?? null); setErrors([]); setError(''); }} />
          </Field>
          {error && <ErrorNote error={error} />}
          {errors.length > 0 && (
            <ul className="import-errors">
              {errors.map((x, i) => <li key={i}><b>{translate("Row")}{" "}{x.row}</b>{x.message}</li>)}
            </ul>
          )}
          <Button tone="primary" block busy={busy} disabled={!file || processing}>{translate("Import")}</Button>
        </form>
      )}
    </Sheet>
  );
}

/* --------------------------------------------------------- hostel plan dates */

function PlanDates({ close, onDone, hostels, ids }: { close: () => void; onDone: () => void; hostels: Hostel[]; ids?: number[] }) {
  const [f, setF] = useState({ scope: 'ALL' as 'ALL' | 'HOSTEL', hostelId: '', validFrom: '', validUntil: '' });
  const { busy, error, submit } = useFormAction();
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const body = { scope: ids ? 'IDS' : f.scope, validFrom: f.validFrom, validUntil: f.validUntil, ...(ids ? { ids } : f.scope === 'HOSTEL' ? { hostelId: Number(f.hostelId) } : {}) };
    const r = await submit(() => api<{ changed: number }>('/admin/students/validity', { body }));
    if (r) { toast(translate("Plan date set for {value1}", { value1: plural(r.changed, 'student') })); onDone(); }
  };
  return (
    <Sheet title={translate("Set hostel plan dates")} onClose={close} size="sm">
      <form className="stack" onSubmit={save}>
        <p className="muted small">{translate("For a new semester (January–June or July–December). Outside these dates students pay normal prices. To give one student different dates, open the student and edit.")}</p>
        {ids ? <p>{translate("Apply to {value1} selected students", { value1: ids.length })}</p>
          : <Segmented label={translate("Who")} value={f.scope} onChange={scope => setF({ ...f, scope })} options={[{ value: 'ALL', label: 'All approved students' }, { value: 'HOSTEL', label: 'One hostel' }]} />}
        {f.scope === 'HOSTEL' && <Field label={translate("Hostel")}><select value={f.hostelId} onChange={e => setF({ ...f, hostelId: e.target.value })}><option value="">{translate("Choose")}</option>{hostels.map(h => <option key={h.id} value={h.id}>{h.name}</option>)}</select></Field>}
        <SemesterPicker from={f.validFrom} until={f.validUntil} onPick={(validFrom, validUntil) => setF({ ...f, validFrom, validUntil })} />
        <div className="field-row">
          <Field label={translate("From")}><input type="date" value={f.validFrom} onChange={e => setF({ ...f, validFrom: e.target.value })} /></Field>
          <Field label={translate("Till")}><input type="date" value={f.validUntil} onChange={e => setF({ ...f, validUntil: e.target.value })} /></Field>
        </div>
        <p className="muted small">{translate("Leave both empty to remove the dates.")}</p>
        {error && <ErrorNote error={error} />}
        <Button tone="primary" block busy={busy} disabled={f.scope === 'HOSTEL' && !f.hostelId}>{translate("Save plan date")}</Button>
      </form>
    </Sheet>
  );
}

/* ---------------------------------------------------------- staff work */

type StaffReport = {
  person: { id: number; name: string; login_id: string; role: string };
  taken: { orders: number; clothes: number; kg: number };
  delivered: { orders: number; clothes: number; mismatches: number };
  money: { cash: number; upi: number; payments: number };
  approvals: { approved: number; rejected: number; walkins: number; resets: number };
  complaints: { handled: number; resolved: number };
  room_changes: number; last_active: string | null;
  order_page:{rows:{id:number;order_no:string;received_at:string;weight_kg:number;collected:number}[];more:boolean;total?:number};
  by_day: { day: string; orders: number; kg: number }[];
};

function StaffWork({ id, name, close }: { id: number; name: string; close: () => void }) {
  const today = todayKey();
  const presets = [
    { key: 'today', label: 'Today', from: today, to: today },
    { key: 'week', label: '7 days', from: shiftDay(today, -6), to: today },
    { key: 'month', label: 'This month', from: `${today.slice(0, 7)}-01`, to: today },
  ];
  const [page,setPage] = useState(0);
  const [r, setRange] = useState({ from: presets[2].from, to: presets[2].to });
  const setR = (range:typeof r) => { setPage(0); setRange(range); };
  const tableView=useTableView('staff-orders-taken');
  useEffect(()=>setPage(0),[tableView.query]);
  const params=new URLSearchParams({...r,page:String(page),...(tableView.query?{columns:tableView.query}:{})});
  const d=useLoad(()=>api<StaffReport>(`/admin/staff/${id}/report?${params}`),[id,params.toString()]);
  const t = d.data;
  return (
    <Sheet title={translate("{value1}: work", { value1: name })} onClose={close} size="md">
      <div className="stack">
        <Segmented label={translate("Period")} value={presets.find(p => p.from === r.from && p.to === r.to)?.key ?? ''} onChange={k => { const p = presets.find(x => x.key === k)!; setR({ from: p.from, to: p.to }); }} options={presets.map(p => ({ value: p.key, label: p.label }))} />
        <div className="field-row">
          <label className="mini-date">{translate("From")}{" "}<input type="date" value={r.from} max={r.to} onChange={e => setR({ ...r, from: e.target.value })} /></label>
          <label className="mini-date">{translate("To")}{" "}<input type="date" value={r.to} min={r.from} onChange={e => setR({ ...r, to: e.target.value })} /></label>
        </div>
        {!t ? (d.error ? <ErrorNote error={d.error} retry={d.reload} /> : <Loading />) : (
          <>
            <p className="muted small">{translate("Last active")}{" "}{t.last_active ? `${ago(t.last_active)} (${when(t.last_active)})` : translate("never")}.</p>
            <div className="work-grid">
              <div><span>{translate("Orders taken")}</span><b>{t.taken.orders}</b><small>{t.taken.clothes}{" "}{translate("clothes,")}{" "}{kg(t.taken.kg)}</small></div>
              <div><span>{translate("Handed over")}</span><b>{t.delivered.orders}</b><small>{t.delivered.mismatches ? translate("{value1} with a count mismatch", { value1: t.delivered.mismatches }) : translate("No count mismatches")}</small></div>
              <div><span>{translate("Money collected")}</span><b>{rupees(Number(t.money.cash) + Number(t.money.upi))}</b><small>{translate("Cash")}{" "}{rupees(t.money.cash)}{translate(", UPI")}{" "}{rupees(t.money.upi)}</small></div>
              <div><span>{translate("Complaints handled")}</span><b>{t.complaints.handled}</b><small>{t.complaints.resolved}{" "}{translate("marked resolved")}</small></div>
              <div><span>{translate("Students approved")}</span><b>{t.approvals.approved}</b><small>{t.approvals.rejected}{" "}{translate("rejected,")}{" "}{t.room_changes}{" "}{translate("room changes")}</small></div>
              <div><span>{translate("Walk-ins and resets")}</span><b>{t.approvals.walkins}</b><small>{plural(Number(t.approvals.resets), 'password reset')}</small></div>
            </div>
            {(t.taken.orders>0||!!tableView.query) && (
              <><AdminTable className="mini-table" key={id+r.from+r.to+tableView.query} tableView={tableView} serverColumns total={t.order_page.total??t.taken.orders} offset={page * 10} loading={d.loading} caption={translate("Orders taken")} headers={<><th>{translate("Order")}</th><th>{translate("Received")}</th><th>{translate("Kg")}</th><th>{translate("Collected on order")}</th></>}>{t.order_page.rows.map(o=><tr key={o.id}><td>{o.order_no}</td><td>{when(o.received_at,'short')}</td><td>{kg(o.weight_kg)}</td><td>{rupees(o.collected)}</td></tr>)}</AdminTable><div className="btn-pair"><Button disabled={!page} onClick={()=>setPage(page-1)}>{translate("Previous")}</Button><Button disabled={!t.order_page.more} onClick={()=>setPage(page+1)}>{translate("Next")}</Button></div></>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}

/** Whether this server can send email (Render: BREVO_API_KEY and MAIL_FROM). */
function MailStatus() {
  const m = useLoad(() => api<{ configured: boolean; from: string | null; local: boolean }>('/admin/mail-status'), []);
  if (!m.data) return null;
  if (m.data.configured) return <p className="mail-ok"><Icon name="check" size={16} />{translate("Email is set up. Codes are sent from")}{" "}{m.data.from}.</p>;
  if (m.data.local) return <p className="muted small">{translate("Test server: codes are printed in the server window instead of emailed.")}</p>;
  return <p className="mail-off"><Icon name="alert" size={16} />{translate("Set up a sender on the server before enabling email codes.")}</p>;
}

type Series = { prefix: string; suffix: string; from: number; to: number; pad: number; blocked?: CardBlock[] };

/** Only letters and digits, like the server: staff can type a card no. without its signs and spaces. */
const looseCard = (v: string) => v.toUpperCase().replace(/[^\p{L}\p{N}]/gu, '');
const formatCard = (x: Series, n: number) => `${x.prefix}${String(n).padStart(x.pad, '0')}${x.suffix}`;
const cardCount = (x: Series) => (x.to - x.from + 1).toLocaleString(uiLocale());

/** Ready-made patterns the admin can start from. */
const CARD_PATTERNS: Series[] = [
  { prefix: 'A', suffix: '', from: 1, to: 3000, pad: 0 },
  { prefix: 'BLUE-', suffix: '', from: 1, to: 500, pad: 3 },
  { prefix: 'H1/', suffix: '', from: 1, to: 200, pad: 0 },
  { prefix: '', suffix: '-B', from: 1, to: 999, pad: 0 },
  { prefix: '#', suffix: '', from: 100, to: 999, pad: 0 },
];

/** Text equal apart from extra digits on the inside (A and A1). Same check as the server. */
const textFits = (x: string, y: string, atEnd: boolean) => {
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  const rest = atEnd ? long.slice(0, long.length - short.length) : long.slice(short.length);
  return (atEnd ? long.endsWith(short) : long.startsWith(short)) && /^\d*$/.test(rest);
};
/** Could a card of this series be read as an order no.? */
const looksLikeOrders = (x: Series, f: OrderNoFormat) => {
  const d = todayKey();
  return textFits(looseCard(x.prefix), looseCard(fillDate(f.prefix.toUpperCase(), d)), false) && textFits(looseCard(x.suffix), looseCard(fillDate(f.suffix.toUpperCase(), d)), true);
};

type CardBlock = { from: number; to: number; reason: 'LOST' | 'DAMAGED' | 'REMOVED' | 'OTHER'; note: string };
const BLOCK_REASONS: { value: CardBlock['reason']; label: string }[] = [
  { value: 'LOST', label: 'Lost' }, { value: 'DAMAGED', label: 'Damaged' }, { value: 'REMOVED', label: 'Taken out of use' }, { value: 'OTHER', label: 'Other' },
];
const blockedCount = (x: Series) => (x.blocked ?? []).reduce((n, b) => n + b.to - b.from + 1, 0);

/** "12, 40-45" → [{12,12}, {40,45}], or the first problem. */
function parseNumbers(text: string, x: Series): { ranges: { from: number; to: number }[]; problem: string | null } {
  const ranges: { from: number; to: number }[] = [];
  for (const part of text.split(/[,\s]+/).filter(Boolean)) {
    const m = /^(\d{1,6})(?:[-–](\d{1,6}))?$/.exec(part);
    if (!m) return { ranges, problem: `“${part}” is not a number or a range like 40-45.` };
    const a = Number(m[1]), b = Number(m[2] ?? m[1]);
    if (a > b) return { ranges, problem: `In ${part} the first number is bigger than the second.` };
    if (a < x.from || b > x.to) return { ranges, problem: `${part} is outside this series (${x.from} to ${x.to}).` };
    ranges.push({ from: a, to: b });
  }
  return { ranges, problem: ranges.length ? null : 'Type card numbers, e.g. 12, 40-45.' };
}

/** Cards of one series that must not be given at the counter: lost, damaged, taken out of use. */
function BlockedCards({ x, onChange }: { x: Series; onChange: (blocked: CardBlock[]) => void }) {
  const [text, setText] = useState('');
  const [reason, setReason] = useState<CardBlock['reason']>('LOST');
  const [note, setNote] = useState('');
  const blocked = x.blocked ?? [];
  const parsed = parseNumbers(text, x);
  const label = (b: CardBlock) => b.from === b.to ? formatCard(x, b.from) : `${formatCard(x, b.from)} – ${formatCard(x, b.to)}`;
  const add = () => {
    if (parsed.problem) return;
    onChange([...blocked, ...parsed.ranges.map(r => ({ ...r, reason, note: note.trim().slice(0, 80) }))]);
    setText(''); setNote('');
  };
  return (
    <div className="blocked-panel">
      <p className="muted small">{translate("Staff can’t give these cards at the counter. Type the numbers only, e.g.")}{" "}<b>12, 40-45</b>.</p>
      {blocked.length > 0 && (
        <ul className="blocked-list">
          {blocked.map((b, i) => (
            <li key={i}>
              <b className="card-no">{label(b)}</b>
              <span>{BLOCK_REASONS.find(r => r.value === b.reason)?.label}{b.note ? `: ${b.note}` : ''}</span>
              <Button size="sm" tone="plain" icon="x" type="button" aria-label={translate("Allow {value1} again", { value1: label(b) })} onClick={() => onChange(blocked.filter((_, j) => j !== i))} />
            </li>
          ))}
        </ul>
      )}
      <div className="blocked-add">
        <Field label={translate("Card numbers")}><input value={text} onChange={e => setText(e.target.value)} placeholder="12, 40-45" inputMode="numeric" /></Field>
        <Field label={translate("Why")}>
          <select value={reason} onChange={e => setReason(e.target.value as CardBlock['reason'])}>{BLOCK_REASONS.map(r => <option key={r.value} value={r.value}>{translate(r.label)}</option>)}</select>
        </Field>
        <Field label={translate("Note (optional)")}><input value={note} onChange={e => setNote(e.target.value)} placeholder={translate("e.g. torn, lost on 20 Nov")} maxLength={80} /></Field>
        <Button type="button" icon="plus" disabled={!!parsed.problem} onClick={add}>{translate("Add")}</Button>
      </div>
      {text && parsed.problem && <p className="bad small">{parsed.problem}</p>}
    </div>
  );
}

type SeriesForm = { prefix: string; suffix: string; from: string; to: string; zeros: boolean };
const BLANK_SERIES: SeriesForm = { prefix: '', suffix: '', from: '1', to: '', zeros: false };
const toForm = (x: Series): SeriesForm => ({ prefix: x.prefix, suffix: x.suffix, from: String(x.from).padStart(x.pad, '0'), to: String(x.to).padStart(x.pad, '0'), zeros: x.pad > 0 });

/** Basket cards tab: the card series the counter uses (anything before and after the number), and a builder with a live preview. */
function CardSeries({ series, orderFormat, onChange, required, onRequired }: { series: Series[]; orderFormat: OrderNoFormat; onChange: (s: Series[]) => void; required: boolean; onRequired: (v: boolean) => void }) {
  const [f, setF] = useState<SeriesForm>(BLANK_SERIES);
  const [editing, setEditing] = useState<number | null>(null);
  const [blocking, setBlocking] = useState<number | null>(null);
  const from = Number(f.from), to = Number(f.to);
  const draft: Series = {
    prefix: f.prefix.toUpperCase().replace(/\s+/g, ' ').trimStart(),
    suffix: f.suffix.toUpperCase().replace(/\s+/g, ' ').trimEnd(),
    from, to, pad: f.zeros ? Math.max(f.from.length, f.to.length) : 0,
  };
  const problem = !f.from || !f.to ? 'Enter the first and the last number.'
    : from > to ? '“From” must not be bigger than “To”.'
    : draft.prefix.length > 12 || draft.suffix.length > 12 ? 'Up to 12 characters before and after the number.'
    : /[<>"`\\]/.test(draft.prefix + draft.suffix) ? 'These signs can’t be used: < > " ` \\'
    : looksLikeOrders(draft, orderFormat) ? `These cards look like your order numbers (${formatOrderNo(orderFormat, orderFormat.start)}). Use other letters or signs.`
    : series.some((x, i) => i !== editing && looseCard(x.prefix) === looseCard(draft.prefix) && looseCard(x.suffix) === looseCard(draft.suffix) && x.from <= to && from <= x.to)
      ? 'These cards overlap a series you already have.'
      : null;
  const sample = problem ? [] : [...new Set([from, from + 1, from + 2].filter(n => n < to))];
  const digits = (v: string) => v.replace(/\D/g, '').slice(0, 6);

  const save = () => {
    if (problem) return;
    const next = [...series];
    // An edited series keeps its not-usable cards that are still inside it.
    if (editing !== null) next[editing] = { ...draft, blocked: (series[editing].blocked ?? []).filter(b => b.from >= from && b.to <= to) }; else next.push({ ...draft, blocked: [] });
    onChange(next);
    setF(BLANK_SERIES);
    setEditing(null);
  };
  const edit = (i: number) => { setF(toForm(series[i])); setEditing(i); };
  const remove = (i: number) => { onChange(series.filter((_, j) => j !== i)); setBlocking(null); if (editing === i) { setEditing(null); setF(BLANK_SERIES); } };

  return (
    <div className="settings-cards cards-tab">
      <section className="ad-card settings-group">
        <h2>{translate("Basket cards")}</h2>
        <p className="muted small">{translate("The numbered card hung on each laundry basket. At the counter staff pick the series and type only the number: 256 becomes A256. A card stays on one basket until it is collected, then it can be used again. Numbers outside a series, cards marked not usable and cards on a basket waiting for pickup are refused.")}</p>
        <Switch checked={required} onChange={onRequired} label={translate("Card no. needed for every order")} hint={translate("Off: staff can leave it empty.")} />
        <div className="series-head"><h3>{translate("Your card series")}</h3>{series.length > 0 && <span className="muted small">{series.length}{" "}{translate("of 20")}</span>}</div>
        {series.length ? (
          <ul className="series-list">
            {series.map((x, i) => (
              <li key={i} className={editing === i ? 'editing' : ''}>
                <span className="series-range"><b className="card-no">{formatCard(x, x.from)}</b><span className="muted">{translate("to")}</span><b className="card-no">{formatCard(x, x.to)}</b></span>
                <small className="muted">{cardCount(x)}{" "}{translate("cards")}{blockedCount(x) ? <>, <span className="bad">{blockedCount(x)}{" "}{translate("not usable")}</span></> : null}</small>
                <span className="series-actions">
                  <Button size="sm" tone="plain" type="button" aria-expanded={blocking === i} onClick={() => setBlocking(blocking === i ? null : i)}>{translate("Not usable")}</Button>
                  <Button size="sm" tone="plain" type="button" onClick={() => edit(i)}>{translate("Edit")}</Button>
                  <Button size="sm" tone="plain" icon="x" type="button" aria-label={translate("Remove series {value1}", { value1: formatCard(x, x.from) })} onClick={() => remove(i)} />
                </span>
                {blocking === i && <BlockedCards x={x} onChange={blocked => onChange(series.map((y, j) => j === i ? { ...y, blocked } : y))} />}
              </li>
            ))}
          </ul>
        ) : (
          <p className="series-empty">{translate("No series yet, so staff can type any card no. Add a series to accept only your own cards.")}</p>
        )}
      </section>

      <section className="ad-card settings-group series-builder">
        <h2>{editing !== null ? translate("Change series") : translate("Add a series")}</h2>
        <p className="muted small">{translate("Put anything before or after the number: letters, a word, signs like - / # or a hostel code.")}</p>
        <div className="series-fields">
          <Field label={translate("Before the number")}><input value={f.prefix} onChange={e => setF({ ...f, prefix: e.target.value.slice(0, 12) })} placeholder={translate("e.g. A, BLUE-, H1/")} autoCapitalize="characters" spellCheck={false} /></Field>
          <Field label={translate("From")}><input inputMode="numeric" value={f.from} onChange={e => { const v = digits(e.target.value); setF({ ...f, from: v, zeros: f.zeros || (v.length > 1 && v.startsWith('0')) }); }} placeholder="1" /></Field>
          <Field label={translate("To")}><input inputMode="numeric" value={f.to} onChange={e => setF({ ...f, to: digits(e.target.value) })} placeholder="3000" /></Field>
          <Field label={translate("After the number")}><input value={f.suffix} onChange={e => setF({ ...f, suffix: e.target.value.slice(0, 12) })} placeholder={translate("e.g. -B, /H2")} autoCapitalize="characters" spellCheck={false} /></Field>
        </div>
        <label className="check-line"><input type="checkbox" checked={f.zeros} onChange={e => setF({ ...f, zeros: e.target.checked })} />{translate("Same number of digits on every card (0001, 0002 … 3000)")}</label>

        <div className={`card-preview${problem ? ' empty' : ''}`} aria-live="polite">
          {problem ? <span>{f.to || f.prefix || f.suffix ? problem : translate("Fill in the boxes to see how the cards will look.")}</span> : (
            <>
              <span className="card-preview-label">{translate("Cards will look like")}</span>
              <span className="card-preview-row">
                {sample.map(n => <b key={n} className="card-no">{formatCard(draft, n)}</b>)}
                {to - from > 3 && <span className="muted">…</span>}
                <b className="card-no">{formatCard(draft, to)}</b>
              </span>
              <small>{cardCount(draft)}{" "}{translate("cards. Staff can type them without signs or spaces:")}{" "}{looseCard(formatCard(draft, to)).toLowerCase()}{" "}{translate("finds")}{" "}{formatCard(draft, to)}.</small>
            </>
          )}
        </div>

        <div className="series-buttons">
          {editing !== null && <Button type="button" tone="plain" onClick={() => { setEditing(null); setF(BLANK_SERIES); }}>{translate("Cancel")}</Button>}
          <Button type="button" tone="primary" icon={editing !== null ? 'check' : 'plus'} disabled={!!problem || series.length >= 20 && editing === null} onClick={save}>{editing !== null ? translate("Update series") : translate("Add series")}</Button>
        </div>

        <div className="series-patterns">
          <span className="muted small">{translate("Start from an example:")}</span>
          {CARD_PATTERNS.map(x => (
            <button key={formatCard(x, x.from)} type="button" onClick={() => { setF(toForm(x)); }}>{formatCard(x, x.from)} – {formatCard(x, x.to)}</button>
          ))}
        </div>
        <p className="muted small">{translate("Then press “Save rules” below. Two series that could give the same card no. are not allowed.")}</p>
      </section>
    </div>
  );
}

/* ---------------------------------------------------------- order numbers */

type OrderNoFormat = { prefix: string; suffix: string; pad: number; start: number; reset: 'NEVER' | 'YEARLY' | 'FY' | 'MONTHLY' };
const ORDER_DATE_PARTS = ['{YYYY}', '{YY}', '{MM}', '{FY}'];

/** Indian financial year: 2026-11-25 → "26-27" (April to March). */
const financialYear = (day: string) => {
  const y = Number(day.slice(0, 4)), m = Number(day.slice(5, 7));
  const a = m >= 4 ? y : y - 1;
  return `${String(a % 100).padStart(2, '0')}-${String((a + 1) % 100).padStart(2, '0')}`;
};
const fillDate = (t: string, day: string) =>
  t.replace(/\{YYYY\}/g, day.slice(0, 4)).replace(/\{YY\}/g, day.slice(2, 4)).replace(/\{MM\}/g, day.slice(5, 7)).replace(/\{FY\}/g, financialYear(day));
const formatOrderNo = (f: OrderNoFormat, n: number, day = todayKey()) =>
  `${fillDate(f.prefix.toUpperCase(), day)}${String(n).padStart(f.pad, '0')}${fillDate(f.suffix.toUpperCase(), day)}`;

/** Same rules as the server, so the admin sees the problem while typing. */
function orderNoProblem(f: OrderNoFormat) {
  const all = (f.prefix + f.suffix).toUpperCase();
  if (!f.start || f.start < 1) return 'Enter the first number (1 or more).';
  if (f.prefix.length > 20 || f.suffix.length > 20) return 'Up to 20 characters before and after the number.';
  if (/[<>"`\\:]/.test(all)) return 'These signs can’t be used: < > " ` \\ :';
  const unknown = (all.match(/\{[^}]*\}?/g) ?? []).filter(t => !ORDER_DATE_PARTS.includes(t));
  if (unknown.length) return `${unknown[0]} is not a date part. Use the date buttons below.`;
  const has = (...t: string[]) => t.some(p => all.includes(p));
  if (f.reset === 'YEARLY' && !has('{YYYY}', '{YY}')) return 'Numbers start again every year, so add the year to the order no. Otherwise numbers would repeat.';
  if (f.reset === 'FY' && !has('{FY}')) return 'Numbers start again every financial year, so add the financial year to the order no. Otherwise numbers would repeat.';
  if (f.reset === 'MONTHLY' && !(has('{MM}') && has('{YYYY}', '{YY}', '{FY}'))) return 'Numbers start again every month, so add the month and the year to the order no. Otherwise numbers would repeat.';
  return null;
}

const ORDER_PATTERNS: { label: string; f: OrderNoFormat }[] = [
  { label: 'EJ-1001', f: { prefix: 'EJ-', suffix: '', pad: 0, start: 1001, reset: 'NEVER' } },
  { label: 'INV/26-27/0001', f: { prefix: 'INV/{FY}/', suffix: '', pad: 4, start: 1, reset: 'FY' } },
  { label: 'LDY2611-001', f: { prefix: 'LDY{YY}{MM}-', suffix: '', pad: 3, start: 1, reset: 'MONTHLY' } },
  { label: '2026/00001/EVJ', f: { prefix: '{YYYY}/', suffix: '/EVJ', pad: 5, start: 1, reset: 'YEARLY' } },
  { label: 'EVERJOY#5001', f: { prefix: 'EVERJOY#', suffix: '', pad: 0, start: 5001, reset: 'NEVER' } },
];
const DATE_BUTTONS = [
  { part: '{YYYY}', label: 'Year', example: (d: string) => d.slice(0, 4) },
  { part: '{YY}', label: 'Year (short)', example: (d: string) => d.slice(2, 4) },
  { part: '{MM}', label: 'Month', example: (d: string) => d.slice(5, 7) },
  { part: '{FY}', label: 'Financial year', example: financialYear },
];
const RESET_LABEL: Record<OrderNoFormat['reset'], string> = {
  NEVER: 'Never: keep counting up',
  FY: 'Every financial year (1 April)',
  YEARLY: 'Every year (1 January)',
  MONTHLY: 'Every month',
};

/** Order numbers tab: the admin's own style of order no. (like an invoice no.), with a live preview. */
function OrderNoStyle({ f, saved, onChange }: { f: OrderNoFormat; saved: OrderNoFormat; onChange: (f: OrderNoFormat) => void }) {
  const info = useLoad(() => api<{ last: { order_no: string; received_at: string } | null; next: string; next_n: number; total: number }>('/admin/order-no'), [JSON.stringify(saved)]);
  const [focus, setFocus] = useState<'prefix' | 'suffix'>('prefix');
  const today = todayKey();
  const problem = orderNoProblem(f);
  const set = (patch: Partial<OrderNoFormat>) => onChange({ ...f, ...patch });
  const addPart = (part: string) => set(focus === 'prefix' ? { prefix: f.prefix + part } : { suffix: f.suffix + part });
  const changed = JSON.stringify(f) !== JSON.stringify(saved);
  // Same style as saved: numbering carries on from the counter. A new style starts at "Start at".
  const sameCounter = f.prefix.toUpperCase() === saved.prefix && f.suffix.toUpperCase() === saved.suffix && f.reset === saved.reset;
  const base = sameCounter && info.data ? Math.max(f.start, info.data.next_n) : f.start;

  return (
    <div className="settings-cards cards-tab">
      <section className="ad-card settings-group">
        <h2>{translate("Order numbers")}</h2>
        <p className="muted small">{translate("Every order gets its own no., like an invoice no. It is printed on the student’s slip, in the register and in reports.")}</p>
        <dl className="order-no-facts">
          <div><dt>{translate("Last order no. given")}</dt><dd>{info.data?.last ? <><b className="order-no-chip">{info.data.last.order_no}</b><small className="muted">{when(info.data.last.received_at, 'date')}</small></> : <span className="muted">{translate("No orders yet")}</span>}</dd></div>
          <div><dt>{translate("Next order no.")}</dt><dd>{info.data ? <b className="order-no-chip next">{info.data.next}</b> : <span className="muted">…</span>}{changed && <small className="muted">{translate("Changes after you save")}</small>}</dd></div>
          <div><dt>{translate("Orders so far")}</dt><dd>{info.data ? info.data.total.toLocaleString(uiLocale()) : '…'}</dd></div>
        </dl>
        <ul className="rule-list">
          <li><Icon name="check" size={16} />{translate("An order no. is never given twice. If your style would repeat a no. that was used before, that no. is skipped.")}</li>
          <li><Icon name="check" size={16} />{translate("A new style applies to new orders only. Old orders keep their numbers.")}</li>
          <li><Icon name="check" size={16} />{translate("Staff can find an order by typing it without signs or spaces, e.g.")}{" "}{codeLike(formatOrderNo(f, f.start || 1, today))}.</li>
        </ul>
      </section>

      <section className="ad-card settings-group series-builder">
        <h2>{translate("Order no. style")}</h2>
        <p className="muted small">{translate("Put anything before or after the number: letters, a word, signs like - / # and the date.")}</p>
        <div className="series-fields order-fields">
          <Field label={translate("Before the number")}><input value={f.prefix} onFocus={() => setFocus('prefix')} onChange={e => set({ prefix: e.target.value.slice(0, 20) })} placeholder={translate("e.g. EJ-, INV/")} autoCapitalize="characters" spellCheck={false} /></Field>
          <Field label={translate("Start at")}><input inputMode="numeric" value={f.start || ''} onChange={e => set({ start: Number(e.target.value.replace(/\D/g, '').slice(0, 8)) })} placeholder="1001" /></Field>
          <Field label={translate("Digits")}>
            <select value={f.pad} onChange={e => set({ pad: Number(e.target.value) })}>
              <option value={0}>1, 2, 3 …</option>
              {[3, 4, 5, 6].map(d => <option key={d} value={d}>{'1'.padStart(d, '0')}</option>)}
            </select>
          </Field>
          <Field label={translate("After the number")}><input value={f.suffix} onFocus={() => setFocus('suffix')} onChange={e => set({ suffix: e.target.value.slice(0, 20) })} placeholder={translate("e.g. /H1")} autoCapitalize="characters" spellCheck={false} /></Field>
        </div>
        <div className="date-parts">
          <span className="muted small">{translate("Add the date")}{" "}{focus === 'prefix' ? translate("before") : translate("after")}{" "}{translate("the number:")}</span>
          {DATE_BUTTONS.map(b => <button key={b.part} type="button" onClick={() => addPart(b.part)}>{translate(b.label)} <b>{b.example(today)}</b></button>)}
        </div>
        <Field label={translate("Start numbering again")}>
          <select value={f.reset} onChange={e => set({ reset: e.target.value as OrderNoFormat['reset'] })}>
            {(Object.keys(RESET_LABEL) as OrderNoFormat['reset'][]).map(k => <option key={k} value={k}>{translate(RESET_LABEL[k])}</option>)}
          </select>
        </Field>

        <div className={`card-preview${problem ? ' empty' : ''}`} aria-live="polite">
          {problem ? <span>{problem}</span> : (
            <>
              <span className="card-preview-label">{translate("New orders will look like")}</span>
              <span className="card-preview-row">
                {[0, 1, 2].map(i => <b key={i} className="order-no-chip">{formatOrderNo(f, base + i, today)}</b>)}
                <span className="muted">…</span>
              </span>
              {sameCounter && base > f.start && <small>{translate("Numbering carries on after the last order in this style (")}{base - 1}).</small>}
              {f.reset !== 'NEVER' && <small>{translate("On")}{" "}{f.reset === 'MONTHLY' ? translate("the 1st of next month") : f.reset === 'FY' ? translate("1 April") : translate("1 January")}{" "}{translate("the date part changes and numbering starts again at")}{" "}{f.start}.</small>}
            </>
          )}
        </div>

        <div className="series-patterns">
          <span className="muted small">{translate("Start from an example:")}</span>
          {ORDER_PATTERNS.map(x => <button key={x.label} type="button" onClick={() => onChange(x.f)}>{formatOrderNo(x.f, x.f.start, today)}</button>)}
        </div>
        <p className="muted small">{translate("Then press “Save rules” below.")}</p>
      </section>
    </div>
  );
}
const codeLike = (no: string) => no.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/* ------------------------------------------------------------------ stats */

type TAT = { orders: number; ready: number; collected: number; to_ready_h: number | null; wait_h: number | null; total_h: number | null; on_time: number | null };
type StatsData = {
  from: string; to: string; by: By;
  overall: TAT;
  byService: (TAT & { name: string })[];
  byStaff: { name: string; taken: number; marked_ready: number; to_ready_h: number | null; handed_over: number; wait_h: number | null }[];
  complaints: {
    total: number; open: number; per_100_orders: number | null; students: number; share_of_customers: number | null; resolve_h: number | null;
    series: { key: string; count: number }[]; byCategory: { name: string; count: number }[];
    repeat: { name: string; id_card_no: string; complaints: number }[];
  };
};

/** 30 h → "30 h", 54 h → "2.3 days" */
const fmtH = (h: number | null) => (h === null ? '–' : h < 48 ? `${h} h` : `${Math.round((h / 24) * 10) / 10} days`);

/** How fast the laundry works (per service and per person) and how often students complain. */
function OfficeQueues(){
  type Row={id:number|null;name:string;location:string;received:number;washing:number;ready:number;late:number};
  const d=useLoad(()=>api<{rows:Row[]}>('/admin/stats/offices'),[],{every:30000});
  return <section className="ad-card stack ops-queues">
    <div className="row-between"><h2>Laundry offices · now</h2><Button size="sm" onClick={d.reload}>Refresh</Button></div>
    <p className="muted small">All open orders, regardless of the date filter. Late orders are also counted in Received or Washing. Updates every 30 seconds.</p>
    {d.error?<ErrorNote error={d.error} retry={d.reload}/>:!d.data?<Loading/>:!d.data.rows.length?<p>No laundry offices yet.</p>:
    <div className="campus-table"><AdminTable selectable={false} detailTitle="Office workload" headers={<>
      <th>Office</th><th>Location</th><th>Received</th><th>Washing</th><th>Ready for pickup</th><th>Late</th>
    </>}>{d.data.rows.map(o=><tr key={o.id??'other'}>
      <td><b>{o.name}</b></td><td>{o.location}</td><td>{o.received}</td><td>{o.washing}</td><td>{o.ready}</td>
      <td className={Number(o.late)?'bad':''}>{o.late}</td>
    </tr>)}</AdminTable></div>}
  </section>;
}

function Stats({ place }: { place: Place }) {
  const today = officeDate(place);
  const presets = [
    { key: '7', label: '7 days', from: shiftDay(today, -6), to: today, by: 'day' as By },
    { key: '14', label: '14 days', from: shiftDay(today, -13), to: today, by: 'day' as By },
    { key: '30', label: '30 days', from: shiftDay(today, -29), to: today, by: 'day' as By },
    { key: 'week12', label: '12 weeks', from: shiftDay(today, -83), to: today, by: 'week' as By },
    { key: 'year', label: '12 months', from: shiftDay(today, -364), to: today, by: 'month' as By },
  ];
  const [p, setP] = useState(presets[2]);
  const [view, setView] = useState<'operations' | 'people' | 'business'>('operations');
  const d = useLoad(() => api<StatsData>(`/admin/stats?from=${p.from}&to=${p.to}&by=${p.by}`), [p.key]);
  const t = d.data;
  const maxReady = Math.max(1, ...(t?.byService.map(x => x.to_ready_h ?? 0) ?? [1]));
  return (
    <div className="stack admin-report-layout">
      <HeaderContent>
        <Segmented label={translate("Period")} value={p.key} onChange={k => setP(presets.find(x => x.key === k)!)} options={presets.map(x => ({ value: x.key, label: x.label }))} />
        <span className="muted small">{when(`${p.from}T12:00:00`, 'date')} – {when(`${p.to}T12:00:00`, 'date')}</span>
      </HeaderContent>
      <Segmented label={translate("Analytics section")} value={view} onChange={setView}
        options={[{ value: 'operations', label: 'Operations' }, { value: 'people', label: 'People' }, { value: 'business', label: place.id < 0 ? 'Workspaces' : place.kind === 'RETAIL' ? 'Retail' : 'Campus' }]} />
      {!t ? (d.error ? <ErrorNote error={d.error} retry={d.reload} /> : <Loading />) : (
        <>
          <div className="kpis" hidden={view !== 'operations'}>
            <Kpi label={translate("Drop-off → ready")} value={fmtH(t.overall.to_ready_h)} note="average turnaround" />
            <Kpi label={translate("Ready → collected")} value={fmtH(t.overall.wait_h)} note="how long baskets wait" />
            <Kpi label={translate("Drop-off → collected")} value={fmtH(t.overall.total_h)} note={`${t.overall.collected} of ${t.overall.orders} orders collected`} />
            <Kpi label={translate("Ready on time")} value={t.overall.on_time === null ? '–' : `${t.overall.on_time}%`} note="by the promised time" warn={t.overall.on_time !== null && t.overall.on_time < 80} />
            <Kpi label={translate("Complaints")} value={String(t.complaints.total)} note={t.complaints.per_100_orders === null ? 'no orders' : `${t.complaints.per_100_orders} per 100 orders`} warn={(t.complaints.per_100_orders ?? 0) > 5} />
          </div>

          {place.id>0 && place.kind==='CAMPUS' && view==='operations' && <OfficeQueues key={place.id}/>}
          <ManagerStats key={p.key} from={p.from} to={p.to} view={view}/>
          <section className="ad-card" hidden={view !== 'operations'}>
            <h2>{translate("Turnaround by service")}</h2>
            {!t.byService.length ? <p className="muted">{translate("No orders in this period.")}</p> : (
              <div className="ledger-wrap flat">
                <AdminTable key={p.key} className="ledger fit" headers={<><th>{translate("Service")}</th><th className="num">{translate("Orders")}</th><th>{translate("Drop-off → ready")}</th><th className="num">{translate("Ready → collected")}</th><th className="num">{translate("Total")}</th><th className="num">{translate("On time")}</th></>}>{t.byService.map(x => (
                    <tr key={x.name}>
                      <td><b>{x.name}</b><small>{x.ready}{" "}{translate("ready,")}{" "}{x.collected}{" "}{translate("collected")}</small></td>
                      <td className="num">{x.orders}</td>
                      <td><span className="meter-row"><span className="hbar" style={{ width: `${((x.to_ready_h ?? 0) / maxReady) * 100}%` }} /><b>{fmtH(x.to_ready_h)}</b></span></td>
                      <td className="num">{fmtH(x.wait_h)}</td>
                      <td className="num">{fmtH(x.total_h)}</td>
                      <td className="num">{x.on_time === null ? '–' : <span className={x.on_time < 80 ? 'bad' : ''}>{x.on_time}%</span>}</td>
                    </tr>
                  ))}</AdminTable>
              </div>
            )}
          </section>

          <section className="ad-card" hidden={view !== 'people'}>
            <h2>{translate("Staff")}</h2>
            <p className="muted small">{translate("Who took orders, who marked them ready (and how long after drop-off), and who handed them over. “Automatic” is the automatic status step.")}</p>
            {!t.byStaff.length ? <p className="muted">{translate("No activity in this period.")}</p> : (
              <div className="ledger-wrap flat">
                <AdminTable key={p.key} className="ledger fit" headers={<><th>{translate("Person")}</th><th className="num">{translate("Orders taken")}</th><th className="num">{translate("Marked ready")}</th><th className="num">{translate("Avg time to ready")}</th><th className="num">{translate("Handed over")}</th><th className="num">{translate("Avg wait before pickup")}</th></>}>{t.byStaff.map(x => (
                    <tr key={x.name}><td><b>{x.name}</b></td><td className="num">{x.taken}</td><td className="num">{x.marked_ready}</td><td className="num">{fmtH(x.to_ready_h)}</td><td className="num">{x.handed_over}</td><td className="num">{fmtH(x.wait_h)}</td></tr>
                  ))}</AdminTable>
              </div>
            )}
          </section>

          <div className="ad-grid">
            <section className="ad-card chart-card">
              <h2>{translate("Complaints per")}{" "}{p.by === 'day' ? translate("day") : p.by === 'week' ? translate("week") : translate("month")}</h2>
              <DayBars days={t.complaints.series.map(x => ({ day: x.key, orders: x.count, kg: 0 }))} by={p.by} unit="complaint" />
            </section>
            <section className="ad-card report-block">
              <h2>{translate("Complaint frequency")}</h2>
              <Row k="Complaints" v={t.complaints.total} />
              <Row k="Still open" v={t.complaints.open} warn={t.complaints.open > 0} />
              <Row k="Per 100 orders" v={t.complaints.per_100_orders ?? '–'} />
              <Row k="People who complained" v={`${t.complaints.students}${t.complaints.share_of_customers !== null ? ` (${t.complaints.share_of_customers}% of customers)` : ''}`} />
              <Row k="Average time to resolve" v={fmtH(t.complaints.resolve_h)} />
            </section>
          </div>
          <div className="ad-grid">
            <ReportBlock title={translate("Complaints by type")}>
              {t.complaints.byCategory.length ? <AdminTable key={p.key} className="mini-table" headers={<><th>{translate("Type")}</th><th>{translate("Complaints")}</th></>}>{t.complaints.byCategory.map(c => <tr key={c.name}><td>{c.name}</td><td className="num">{c.count}</td></tr>)}</AdminTable> : <p className="muted">{translate("No complaints.")}</p>}
            </ReportBlock>
            <ReportBlock title={translate("Complain often (2 or more)")}>
              {t.complaints.repeat.length ? <AdminTable key={p.key} className="mini-table" headers={<><th>{translate("Name")}</th><th>{translate("Complaints")}</th></>}>{t.complaints.repeat.map(c => <tr key={c.id_card_no}><td>{c.name}<small>{c.id_card_no}</small></td><td className="num">{c.complaints}</td></tr>)}</AdminTable> : <p className="muted">{translate("Nobody complained more than once.")}</p>}
            </ReportBlock>
          </div>
        </>
      )}
    </div>
  );
}

const Kpi = ({ label, value, note, warn }: { label: string; value: string; note?: string; warn?: boolean }) => (
  <div className={`kpi${warn ? ' warn' : ''}`}><span>{translate(label)}</span><b>{value}</b>{note && <small>{translate(note)}</small>}</div>
);

function Fact({title,children}:{title:string;children:ReactNode}) {
  return <span className="ops-fact"><small>{title}</small>{children}</span>;
}

function OpsDashboard({o,place}:{o:Overview;place:Place}){
  const {can,all}=useEmployee();
  const backup=useAction();
  const campus=place.kind==='CAMPUS';
  const offices=useLoad(()=>campus && can('reports')?api<{rows:{id:number|null;name:string;location:string;received:number;washing:number;ready:number}[]}>('/admin/stats/offices'):Promise.resolve(undefined),[],{every:30000});
  const {ops,month,open}=o;
  const today=officeDate(place);
  const percent=(value:number,total:number)=>total?Math.round(value*100/total)+'%':'—';
  const queue=(name:string,n:number,status:string,desc:string,icon:string,tone:string)=>
    <a className="ops-task" href={can('orders')?officeLink(place,'register?status='+status+(status==='COOLDOWN'?'':'&from=')):undefined}>
      <span>{name}<small className={tone}><SymbolIcon name={icon}/>{desc}</small></span><strong>{n}</strong></a>;
  const panel=(name:string,content:ReactNode,cls='',action?:ReactNode)=>
    <section className={'ad-card ops-panel '+cls}><header><h2>{name}<SymbolIcon name="lightbulb"/></h2>{action}</header>{content}</section>;
  const bar=(value:number,total:number,color='var(--accent)')=><div className="ops-bar"><i style={{width:total?percent(value,total):'0%',background:color}}/></div>;
  const rows=offices.data?.rows;
  const people=campus?'Students':'Customers';
  return <>
    <HeaderContent>
      {all && <Button busy={backup.busy} icon="download" onClick={()=>backup.run(()=>download('/admin/backup','everjoy-backup.json'),'Backup downloaded')}>Download Backup</Button>}
      {can('orders') && <a className="btn btn-primary" href={officeLink(place,'register')}><SymbolIcon name="receipt_long"/>Open Order Ledger</a>}
    </HeaderContent>
    <HeaderContent info>
      <Fact title="Status"><span className="ops-online">●</span> {place.status==='ACTIVE'?(rows?plural(rows.filter(r=>r.id!=null).length,'office')+' configured':'Active'):'Paused'}</Fact>
      <Fact title={campus?'Campus ID':'Outlet ID'}>{place.code}</Fact>
      <Fact title="Period">{when(today.slice(0,8)+'01T12:00:00','date')} – {when(today+'T12:00:00','date')}</Fact>
      <Fact title="Coverage">{campus && ops && ops.hostels+' Hostels · '}{o.totals.students.toLocaleString()} {people}</Fact>
      <Fact title="Verification">{ops?.twoSided?<b className="ops-online">2-Sided Codes Enforced</b>:<span>See workspace rules</span>}</Fact>
    </HeaderContent>
    <div className="ops-dashboard">
      <div>
        {panel('Items to Complete',<>
          {queue('Uncollected > 3 Days',open.uncollected,'AGED_READY','Pending pickup','warning','warn')}
          {campus && ops && queue('Cooldown Overrides',ops.overrides,'COOLDOWN','This month','error','bad')}
          {queue('Ready for Pickup',open.ready,'READY','At counter','inventory_2','blue')}
          {!!open.late && queue('Late Orders',open.late,'LATE','Past promised time','schedule','bad')}
        </>,'tasks')}
        {ops && panel('Code Integrity',<div className="ops-figures">
          <Fact title="In ✓ Verified"><strong>{percent(ops.verified,month.orders)}</strong></Fact>
          <Fact title="Count mismatches"><strong>{ops.mismatches}</strong></Fact>
        </div>,'integrity',can('orders') && <a href={officeLink(place,'register')}>View All</a>)}
      </div>
      <div>
        {ops && panel('Turnaround & SLA',<>
          {!!open.uncollected && <a className="ops-alert" href={can('orders')?officeLink(place,'register?status=AGED_READY&from='):undefined}><SymbolIcon name="warning"/>{open.uncollected} awaiting pickup over 3 days</a>}
          <div className="ops-line"><strong>{ops.hours==null?'—':Number(ops.hours).toFixed(1)+' h'}</strong>Avg. turnaround</div>
          {bar(ops.on_time,ops.finished,'var(--good)')}
          <div className="ops-line">By promised time <b className="ops-online">{percent(ops.on_time,ops.finished)} on time</b></div>
        </>,'sla')}
        {panel('Weight Washed',<>
          <div className="ops-line"><b>{kg(month.kg)}</b>This month</div>
          {bar(o.today.kg,month.kg,'var(--good)')}
          <div className="ops-line">Today <b>{kg(o.today.kg)} kg</b></div>
        </>,'weight')}
      </div>
      <div>
        {panel('Orders & UPI',<>
          {ops && <><div className="ops-stacked"><i style={{flex:ops.delivered}}/><i style={{flex:Math.max(month.orders-ops.delivered,0)}}/></div>
            <p>{ops.upi_count} of {month.orders} orders paid by UPI · <b className="ops-online">{rupees(ops.upi)}</b></p></>}
          <div className="ops-figures">
            <Fact title="Handed Over">{ops?.delivered??'—'} orders</Fact><Fact title="Ready Pickup">{open.ready} orders</Fact>
            <Fact title="Weight">{kg(month.kg)}</Fact><Fact title="Served">{month.students} / {o.totals.students.toLocaleString()}</Fact>
          </div>
        </>,'upi')}
        {campus && can('reports') && panel('Laundry Offices',<>
          <div className="ops-line">Office · location<span>Open / Ready</span></div>
          {offices.error?<ErrorNote error={offices.error} retry={offices.reload}/>:!rows?<Loading/>:!rows.length?'No offices yet':rows.map(r=>
            <a className="ops-task" href={officeLink(place,'stats')} key={r.id??'other'}><span>{r.name}<small>{r.location}</small></span>
              <b>{Number(r.received)+Number(r.washing)+Number(r.ready)} / {r.ready}</b></a>)}
        </>,'offices',<a href={officeLink(place,'stats')}>View Details</a>)}
      </div>
      <div>
        {panel('Security Audit Feed',<>
          {o.recent.slice(0,5).map((r,i)=><div className="ops-task" key={i}><span>{actionText(r.action)}<small>{r.actor_name||'System'} · {ago(r.created_at)}</small></span><b className="blue">{r.entity_id}</b></div>)}
          {!o.recent.length && 'No recent events'}
        </>,'audit',all && <a href={officeLink(place,'activity')}>Full log</a>)}
        {campus && panel('Volume by Hostel',<>
          {o.hostels.slice(0,6).map(h=><div key={h.name}><div className="ops-line"><b>{h.name}</b>{percent(h.kg,month.kg)} · {kg(h.kg)}</div>{bar(h.kg,month.kg)}</div>)}
          {!o.hostels.length && 'No hostel orders this month'}
        </>,'volume',<span>{kg(month.kg)}</span>)}
      </div>
    </div>
  </>;
}

function ExceptionHeader({counts}:{counts?:{open:number;unassigned:number;overdue:number}}){
  const {place,data}=useOffice();
  return <>
    <HeaderContent><a className="btn btn-primary" href={officeLink(place,'register')}><SymbolIcon name="receipt_long"/>Open Order Ledger</a></HeaderContent>
    <HeaderContent info>
      <Fact title="Open Exceptions">{counts?.open??'—'} open · {data?.open.uncollected??'—'} uncollected</Fact>
      <Fact title="Unassigned">{counts?.unassigned??'—'} cases</Fact>
      <Fact title="Overdue">{counts?.overdue??'—'} follow-ups</Fact>
      <Fact title="Policy">Ready &gt; 3 days escalation</Fact>
    </HeaderContent>
  </>;
}

import { AdminTable } from './admin-table';
import { useEffect,useState } from 'react';
import {useTableView} from './table-view';
import { api } from './api';
import { translate } from './i18n';
import { shiftDay, useAction, useLoad, when } from './lib';
import { Button, Empty, ErrorNote, Field, Loading, Segmented, Sheet } from './ui';
import type { Place } from './workspaces';

type ViewPage = 'register' | 'reports';
type DateMode = 'fixed' | 'today' | 'week' | 'month' | 'last';
type SavedView = { id:number; name:string; dateMode:DateMode; filters:Record<string,string> };
const periods: Record<DateMode, string> = { fixed:'Exact dates', today:'Today', week:'Last 7 days', month:'This month', last:'Last month' };

export function savedViewDates(dateMode: Exclude<DateMode, 'fixed'>, page: ViewPage, today: string) {
  const start = today.slice(0, 7) + '-01';
  if (dateMode === 'today') return { from: today, to: today };
  if (dateMode === 'week') return { from: shiftDay(today, -6), to: today };
  if (dateMode === 'month') return { from: start, to: page === 'register' ? '' : today };
  const last = shiftDay(start, -1);
  return { from: last.slice(0,7) + '-01', to: last };
}

export function SavedViews({ page, place, filters, today, apply }: {
  page:ViewPage; place:Place; filters:Record<string,string>; today:string; apply:(filters:Record<string,string>)=>void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [name, setName] = useState('');
  const [dateMode, setDateMode] = useState<DateMode>('fixed');
  const [deleting, setDeleting] = useState<SavedView | null>(null);
  const { busy, run } = useAction();
  const views = useLoad(() => api<{ rows:SavedView[] }>(`/admin/saved-views?page=${page}`), [page, place.id]);
  const methods: DateMode[] = page === 'register' ? ['fixed','month'] : ['fixed','today','week','month','last'];
  const save = async () => {
    const keptFilters = { ...filters };
    delete keptFilters.q;
    const saved = await run(() => api<{ id:number }>('/admin/saved-views', { method:'POST', body:{ page,name,dateMode,filters:keptFilters } }), translate('View saved'));
    if (!saved) return;
    setName('');
    await views.reload();
  };
  const remove = async (id:number) => {
    const removed = await run(async () => {
      await api(`/admin/saved-views/${id}`, { method:'DELETE' });
      return true;
    }, translate('Saved view deleted'));
    if (removed) {
      setDeleting(null);
      await views.reload();
    }
  };
  return <section className="stack">
    <div className="filters">
      <Button icon="list" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{translate('Saved views')}</Button>
    </div>
    {expanded && <div className="ad-card stack">
      <p className="muted small">{place.name} · {translate('Private to your account')}</p>
      {views.error ? <ErrorNote error={views.error} retry={views.reload}/> : !views.data ? <Loading/> :
        views.data.rows.map(view => <div className="row-between filters" key={view.id}>
          <Button onClick={() => apply(view.dateMode === 'fixed' ? view.filters : { ...view.filters, ...savedViewDates(view.dateMode, page, today) })}>{view.name}</Button>
          <span className="muted small">{translate(periods[view.dateMode])}</span>
          {place.status === 'ACTIVE' && <Button size="sm" onClick={() => setDeleting(view)}>{translate('Delete')}</Button>}
        </div>)}
      {place.status === 'ACTIVE' && <form className="stack" onSubmit={event => { event.preventDefault(); void save(); }}>
        <div className="filters">
          <Field label={translate('View name')}><input required maxLength={60} value={name} onChange={e => setName(e.target.value)}/></Field>
          <Field label={translate('Dates')}><select aria-label={translate('Dates')} value={dateMode} onChange={e => setDateMode(e.target.value as DateMode)}>
            {methods.map(mode => <option key={mode} value={mode}>{translate(periods[mode])}</option>)}
          </select></Field>
          <Button tone="primary" busy={busy} type="submit" disabled={!name.trim()}>{translate('Save current view')}</Button>
        </div>
        {page === 'register' && <p className="muted small">{translate('Search text is excluded from saved views.')}</p>}
      </form>}
    </div>}
    {deleting && <Sheet title={translate('Delete saved view')} onClose={() => { if (!busy) setDeleting(null); }} size="sm">
      <div className="stack">
        <p>{deleting.name}</p>
        <Button tone="danger" busy={busy} onClick={() => void remove(deleting.id)}>{translate('Delete')}</Button>
      </div>
    </Sheet>}
  </section>;
}

type Exception = {
  customer_name?:string; hostel_name?:string;room_no?:string;basket_cards?:string;office_name?:string;
  kind:'ORDER'|'COMPLAINT'|'STUDENT'; id:number; label:string; created_at:string; reason:string|null;
  assignee_id:number|null; assignee_name:string|null; due_on:string|null; follow_up:'OPEN'|'FOLLOWING_UP'|'RESOLVED';
};
type Assignee = { id:number; name:string };
type Inbox = { counts?:Record<InboxFilter,number>; total:number; rows:Exception[]; assignees:Assignee[]; more:boolean; today:string; canEdit:boolean };
const filters = [
  { value:'open', label:'All open' }, { value:'mine', label:'Assigned to me' },
  { value:'unassigned', label:'Unassigned' }, { value:'overdue', label:'Overdue' }, { value:'resolved', label:'Resolved' },
] as const;
const sourceLabels = { ORDER:'Order', COMPLAINT:'Complaint', STUDENT:'Student approval' };
const states = { OPEN:'Open', FOLLOWING_UP:'Following up', RESOLVED:'Resolved' };
type InboxFilter = typeof filters[number]['value'];

export function Exceptions({ personal = false, version, openSource, header }: { header?:(counts?:Inbox['counts'])=>React.ReactNode;personal?:boolean; version:number; openSource:(source:Exception)=>void }) {
  const [filter, setFilter] = useState<InboxFilter>('open');
  const [offset, setOffset] = useState(0);
  const [editing, setEditing] = useState<Exception|null>(null);
  const path = personal ? '/ops/exceptions' : '/admin/exceptions';
  const tableView=useTableView('exceptions');
  useEffect(()=>setOffset(0),[tableView.query]);
  const params=new URLSearchParams({filter,offset:String(offset),...(tableView.query&&!personal?{columns:tableView.query}:{})});
  const list = useLoad(() => api<Inbox>(`${path}?${params}`), [path, params.toString(), version], { every: 60_000 });
  const data = list.data;
  return <div className="stack">
    {header?.(data?.counts)}
    {!personal && <Segmented label={translate('Exceptions')} value={filter} onChange={next => { setFilter(next); setOffset(0); }}
      options={filters.map(f=>({...f,label:translate(f.label)+(data?.counts?' ('+data.counts[f.value]+')':'')}))}/>}
    {list.error ? <ErrorNote error={list.error} retry={list.reload}/> : !data ? <Loading/> :
      personal && data.rows.length === 0 ? <Empty icon="check" title={translate('No exceptions in this view')}/> :
      personal ? <ul className="complaint-list">
        {data.rows.map(row => <li key={row.kind + row.id}>
          <button type="button" onClick={() => openSource(row)}>
            <span className="cl-top"><b>{translate(sourceLabels[row.kind])} · {sourceLabel(row)}</b><span>{translate(states[row.follow_up])}</span></span>
            {row.reason && <span className="cl-desc">{translate(row.reason)}</span>}
            {row.due_on && <small>{translate('Follow-up due')} · {when(row.due_on + 'T12:00:00', 'date')}</small>}
          </button>
          {data.canEdit && <Button size="sm" onClick={() => setEditing(row)}>{translate('Edit follow-up')}</Button>}
        </li>)}
      </ul> : <div className="ledger-wrap"><AdminTable className="ledger fit ops-exceptions" key={filter+tableView.query} tableView={tableView} serverColumns total={data.total} offset={offset} loading={list.loading} headers={<>{['Source case','Created','Assigned to','Follow-up due','Status','Actions'].map(label => <th key={label}>{translate(label)}</th>)}</>}>{data.rows.map(row => <tr key={row.kind + row.id} onClick={()=>openSource(row)}>
          <td><b>{translate(row.reason||sourceLabels[row.kind])}</b>
            <button className="link-btn" onClick={() => openSource(row)}>{sourceLabel(row)}{row.basket_cards && ' · '+row.basket_cards}</button></td>
          <td>{when(row.created_at, 'date')}</td>
          <td>{row.assignee_name || translate('Unassigned')}</td>
          <td className={row.follow_up !== 'RESOLVED' && row.due_on && row.due_on < data.today ? 'bad' : undefined}>
            {row.due_on ? when(row.due_on + 'T12:00:00', 'date') : '–'}
          </td>
          <td><span className={'ops-tag '+(row.follow_up==='RESOLVED'?'success':'')}>{translate(states[row.follow_up])}</span></td>
          <td>{row.follow_up !== 'RESOLVED' && data.canEdit && <Button size="sm" onClick={() => setEditing(row)}>{translate('Edit follow-up')}</Button>}</td>
        </tr>)}</AdminTable></div>}
    {(offset > 0 || data?.more) && <div className="filters">
      <Button disabled={!offset || list.loading} onClick={() => setOffset(Math.max(0, offset - 50))}>{translate('Previous')}</Button>
      <Button disabled={!data?.more || list.loading} onClick={() => setOffset(offset + 50)}>{translate('Next')}</Button>
    </div>}
    {editing && data && <ExceptionEditor personal={personal} path={path} row={editing} assignees={data.assignees} close={() => setEditing(null)} saved={() => { setEditing(null); void list.reload(); }}/>}
  </div>;
}

function sourceLabel(row:Exception) {
  return row.kind === 'COMPLAINT' ? translate(row.label) + ' #' + row.id : row.label;
}

function ExceptionEditor({ personal, path, row, assignees, close, saved }: {
  personal:boolean; path:string; row:Exception; assignees:Assignee[]; close:()=>void; saved:()=>void;
}) {
  const [assignee, setAssignee] = useState(String(row.assignee_id || ''));
  const [dueOn, setDueOn] = useState(row.due_on || '');
  const [followUp, setFollowUp] = useState<'OPEN'|'FOLLOWING_UP'>(row.follow_up === 'FOLLOWING_UP' ? 'FOLLOWING_UP' : 'OPEN');
  const { busy, run } = useAction();
  const save = async () => {
    const updated = await run(async () => {
      const body = personal ? { followUp } : { assigneeId:assignee ? Number(assignee) : null,dueOn:dueOn || null,followUp };
      await api(`${path}/${row.kind}/${row.id}`, { method:'PUT', body });
      return true;
    }, translate('Follow-up saved'));
    if (updated) saved();
  };
  return <Sheet title={translate('Edit follow-up')} onClose={() => { if (!busy) close(); }} size="sm">
    <form className="stack" onSubmit={event => { event.preventDefault(); void save(); }}>
      {!personal && row.customer_name && <p><b>{row.customer_name}</b><br/>{[row.hostel_name,row.room_no,row.office_name].filter(Boolean).join(' · ')}</p>}
      {!personal && <>
      <Field label={translate('Assigned to')}><select aria-label={translate('Assigned to')} value={assignee} onChange={event => setAssignee(event.target.value)}>
        <option value="">{translate('Unassigned')}</option>{assignees.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
      </select></Field>
      <Field label={translate('Follow-up due')}><input type="date" value={dueOn} onChange={event => setDueOn(event.target.value)}/></Field>
      </>}
      <Field label={translate('Status')}><select aria-label={translate('Status')} value={followUp} onChange={event => setFollowUp(event.target.value === 'FOLLOWING_UP' ? 'FOLLOWING_UP' : 'OPEN')}>
        <option value="OPEN">{translate('Open')}</option><option value="FOLLOWING_UP">{translate('Following up')}</option>
      </select></Field>
      <Button type="submit" tone="primary" busy={busy}>{translate('Save')}</Button>
    </form>
  </Sheet>;
}

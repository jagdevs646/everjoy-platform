import { Children, Fragment, cloneElement, isValidElement, useLayoutEffect, useRef, useState, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { translate, uiLocale } from './i18n';
import { Button, IconButton } from './ui';
import {ColumnMenu,CustomizeTable,orderedColumns,useTableView,type TableController} from './table-view';

export function PageCheck({ checked, mixed, disabled, onChange }: {
  checked: boolean; mixed: boolean; disabled?: boolean; onChange: (checked: boolean) => void;
}) {
  const label = translate('Select all shown');
  return <th scope="col" className="check-col" data-column="select">
    <label title={label}>
      <input type="checkbox" aria-label={label} checked={checked} disabled={disabled}
        ref={el => { if (el) el.indeterminate = mixed; }}
        onChange={e => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  </th>;
}

type Row = ReactElement<ComponentProps<'tr'>, 'tr'>;
type Cell = ComponentProps<'td'> & {
  'data-column'?:string; 'data-value'?:string|number; 'data-optional'?:true; 'data-readonly'?:true;
};
type GridCell=ReactElement<Cell>;

function cellElements(nodes:ReactNode):GridCell[]{
  return Children.toArray(nodes).flatMap(node=>{
    if(!isValidElement<Cell>(node))return [];
    return node.type===Fragment?cellElements(node.props.children):[node];
  });
}

const labelText=(nodes:ReactNode):string=>Children.toArray(nodes).map(node=>
  typeof node==='string'||typeof node==='number'?String(node):isValidElement<Cell>(node)?labelText(node.props.children):'').join('').trim();


// Read the original cells, before checkbox injection and visual truncation.
// Fragments and conditional columns are common in the reports.
function cells(nodes: ReactNode): ReactNode[] {
  return Children.toArray(nodes).flatMap(node => {
    if (!isValidElement<Cell>(node)) return [];
    if (node.type === Fragment) return cells(node.props.children);
    if (node.props['aria-hidden'] === 'true' || node.props['aria-hidden'] === true) return [];
    return [node.props.children];
  });
}

// Some tables are already inside a sheet. A modal dialog keeps keyboard focus
// local and lets Escape dismiss just this view without closing the parent.
function RowDetails({row, headers, title, close}: {row:Row; headers:ReactNode; title:ReactNode; close:()=>void}) {
  const ref = useRef<HTMLDialogElement>(null);
  // Close before React removes the dialog so the browser restores row focus.
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const labels=cells(headers);
  return <dialog className="table-record" ref={ref} onCancel={event => { event.preventDefault(); close(); }}
    onKeyDown={event=>{if(event.key==='Escape')event.stopPropagation()}}
    onClick={event=>{if(event.target===event.currentTarget)close()}}
    aria-label={typeof title==='string'?title:translate('Row details')}>
    <header><h2>{title}</h2><IconButton icon="x" label={translate('Close')} onClick={close}/></header>
    <dl>{cells(row.props.children).map((value,i)=>
      <div key={i}><dt>{labels[i]}</dt><dd>{value??'–'}</dd></div>)}</dl>
  </dialog>;
}

type Props = {
  selectable?: boolean;
  detailTitle?: string;
  children: Row[];
  headers: ReactNode;
  caption?: ReactNode;
  className?: string;
  total?: number;
  offset?: number;
  customers?: boolean;
  loading?: boolean;
  viewId?: string;
  tableView?: TableController;
  serverColumns?: boolean;
  clientPage?: {size:number;offset:number;setTotal:(total:number)=>void};
  leadingHeader?: ReactNode;
  customize?: {open:boolean;close:()=>void;scope?:Record<string,string>;scopeFields?:Record<string,string>;applyScope?:(scope:Record<string,string>)=>void;resetScope?:()=>void};
};

// Key paged tables by filter (never page). When all matches are selected,
// store only explicitly unchecked keys, without downloading the whole dataset.
export function AdminTable({ selectable=true, detailTitle, children: rows, headers, caption, className = '', total = rows.length, offset = 0, customers, loading, viewId, tableView, serverColumns, clientPage, leadingHeader, customize }: Props) {
  const headings=cellElements(headers);
  const local=useTableView(viewId??window.location.hash.split('?')[0]+':'+(detailTitle||labelText(caption))+':'+headings.map(h=>h.props['data-column']??labelText(h.props.children)).join('|'));
  const table=tableView??local;
  const view=table.view;
  let position=0;
  const columns=headings.map((heading,index)=>{
    const label=labelText(heading.props.children);
    const key=heading.props['data-column']??String(index);
    const start=position;
    const span=heading.props.colSpan??1;
    position+=span;
    return {heading,start,span,key,label,optional:heading.props['data-optional']===true,
      configurable:!!label && !heading.props['data-readonly'] && label!=='Actions' && key!=='actions'};
  });
  const ordered=table.enabled?orderedColumns(columns,view.order):columns;
  const hidden=(column:typeof columns[number])=>table.enabled && (view.hidden.includes(column.key) || column.optional && !view.order.includes(column.key));
  const hasVisibleColumn=ordered.some(column=>!hidden(column));
  const visible=(column:typeof columns[number])=>!hidden(column)||!hasVisibleColumn&&column===ordered[0];
  const [customizing,setCustomizing]=useState(false);
  const [menu,setMenu]=useState<string>();
  const active=columns.find(column=>column.key===menu);
  const ref=useRef<HTMLTableElement>(null);
  const [values,setValues]=useState<Record<string,Record<string,string>>>({});
  // Read the displayed values of local summary tables, including badges and formatted totals.
  // Rows and cells stay mounted so filtering never loses an underlying record or action.
  useLayoutEffect(()=>{
    if(!table.enabled||serverColumns||!table.query||!ref.current)return;
    const next=Object.fromEntries(Array.from(ref.current.tBodies[0]?.rows??[]).flatMap(row=>
      row.dataset.rowKey ? [[row.dataset.rowKey,Object.fromEntries(Array.from(row.cells).flatMap(cell=>
        cell.dataset.field?[[cell.dataset.field,(cell.dataset.value??cell.textContent??'').trim()]]:[]))]] : []));
    setValues(current=>JSON.stringify(current)===JSON.stringify(next)?current:next);
  });
  const included=(key:string)=>{
    if(!table.enabled||serverColumns||!values[key])return true;
    return Object.entries(view.filters).every(([column,{mode,value}])=>{
      if(!columns.some(c=>c.key===column))return true;
      const actual=(values[key][column]??'').toLocaleLowerCase();
      const expected=value.toLocaleLowerCase();
      const blank=!actual||actual==='–'||actual==='—';
      if(mode==='blank')return blank;
      if(mode==='filled')return !blank;
      if(mode==='equals')return actual===expected;
      return actual.includes(expected);
    });
  };
  const sort=view.sort;
  const rowOrder=table.enabled && !serverColumns && sort
    ? [...rows].sort((a,b)=>{
        const left=values[String(a.key)]?.[sort.key]??'';
        const right=values[String(b.key)]?.[sort.key]??'';
        const number=/^(?:₹\s*)?-?[0-9][0-9,]*(?:\.[0-9]+)?(?: kg)?$/;
        const compare=number.test(left)&&number.test(right)
          ?parseFloat(left.replace(/[₹,]/g,''))-parseFloat(right.replace(/[₹,]/g,''))
          :left.localeCompare(right,uiLocale(),{numeric:true,sensitivity:'base'});
        return compare*(sort.direction==='asc'?1:-1);
      })
    : rows;
  const [recordKey, setRecordKey] = useState<string|null>(null);
  const record = recordKey === null ? undefined : rows.find(row=>String(row.key)===recordKey);
  const [selection, setSelection] = useState({ all: false, keys: new Set<string>() });
  const matches=rowOrder.map(row=>String(row.key)).filter(included);
  const keys=clientPage?matches.slice(clientPage.offset,clientPage.offset+clientPage.size):matches;
  const onPage=new Set(keys);
  useLayoutEffect(()=>{clientPage?.setTotal(matches.length);},[clientPage?.setTotal,matches.length]);
  const selected = (key: string) => selection.all !== selection.keys.has(key);
  const shown = keys.filter(selected).length;
  const checked = shown > 0 && shown === keys.length;
  const count = total === rows.length ? shown : Math.max(0, Math.min(total, selection.all ? total - selection.keys.size : selection.keys.size));
  const toggle = (ids: string[], on: boolean) => setSelection(prev => {
    const next = new Set(prev.keys);
    for (const id of ids) {
      if (prev.all === on) next.delete(id);
      else next.add(id);
    }
    return { all: prev.all, keys: next };
  });
  const select = (all: boolean) => setSelection({ all, keys: new Set() });
  return <>
    {table.enabled && !customize && <div className="column-table-tools">
      <Button type="button" size="sm" icon="sliders" onClick={()=>setCustomizing(true)}>Customize table</Button>
    </div>}
    {table.enabled && (customize?.open??customizing) && <CustomizeTable table={table} columns={columns}
      close={customize?.close??(()=>setCustomizing(false))} scope={customize?.scope} scopeFields={customize?.scopeFields} applyScope={customize?.applyScope} resetScope={customize?.resetScope}/>}
    {table.enabled && !!table.query && ordered.some(c=>!visible(c)&&view.filters[c.key]) &&
      <p className="column-filter-note" role="status">Filters are active on hidden columns.</p>}
    {table.enabled && active && <ColumnMenu key={active.key} column={active} table={table} close={()=>setMenu(undefined)}/>}
    {selectable && count > 0 && <div className="table-selection">
      <span role="status">{count.toLocaleString(uiLocale())} {translate('selected')}</span>
      {checked && total > rows.length && count < total && (serverColumns || !table.query) && <Button size="sm" disabled={loading} onClick={() => select(true)}>
        {customers ? translate('Select all {value1} matching customers', { value1: total.toLocaleString(uiLocale()) })
          : translate('Select all {value1} matching rows', { value1: total.toLocaleString(uiLocale()) })}
      </Button>}
      <Button size="sm" tone="plain" onClick={() => select(false)}>{translate('Clear')}</Button>
    </div>}
    <table className={className} ref={ref}>
      {caption && <caption>{caption}</caption>}
      <thead><tr>{selectable && <PageCheck checked={checked} mixed={shown > 0 && !checked} disabled={loading || !keys.length}
        onChange={on => toggle(keys, on)} />}{leadingHeader}{table.enabled?ordered.map(c=>cloneElement(c.heading,{
        key:c.key, hidden:!visible(c), 'data-column':c.key,
        'aria-sort':sort?.key===c.key?(sort.direction==='asc'?'ascending':'descending'):undefined,
      },c.configurable?<div className="column-heading"><span>{c.heading.props.children}</span>
        <button type="button" className="column-menu-toggle" aria-haspopup="dialog"
          aria-label={'Filter and sort '+c.label} title={'Filter and sort '+c.label}
          data-active={!!view.filters[c.key]||sort?.key===c.key} onClick={()=>setMenu(c.key)}>
          {sort?.key===c.key?(sort.direction==='asc'?'↑':'↓'):view.filters[c.key]?'●':'▾'}
        </button></div>:c.heading.props.children)):headers}</tr></thead>
      <tbody>{rowOrder.map((row, i) => {
        const key = String(row.key);
        const cells=table.enabled?cellElements(row.props.children):[];
        const prefix=leadingHeader?1:0;
        const rendered=table.enabled?[
          ...cells.slice(0,prefix),
          ...ordered.flatMap(c=>cells.slice(c.start+prefix,c.start+prefix+c.span).map((cell,j)=>
            cloneElement(cell,{key:c.key+'-'+j,hidden:!visible(c),'data-field':j===0?c.key:undefined} as Cell))),
        ]:row.props.children;
        const on = selected(key);
        return cloneElement(row, {
          className: [row.props.className, on && 'sel'].filter(Boolean).join(' '),
          hidden:!onPage.has(key),
          ...{'data-row-key':key},
          tabIndex:0,
          'aria-haspopup':'dialog',
          onClick:event=>{
            if ((event.target as Element).closest('button,a,input,label,select,textarea,.check-col')) return;
            if (row.props.onClick) row.props.onClick(event);
            else setRecordKey(key);
          },
          onKeyDown:event=>{
            if (event.target!==event.currentTarget || event.repeat) return;
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              event.currentTarget.click();
            } else row.props.onKeyDown?.(event);
          },
        },
          selectable && <td className="check-col" onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
            <input type="checkbox" checked={on} disabled={loading}
              aria-label={translate('Select row {value1}', { value1: offset + i + 1 })}
              onChange={e => toggle([key], e.target.checked)} />
          </td>, rendered);
      })}
      {table.enabled && !keys.length && <tr><td colSpan={ordered.filter(visible).reduce((sum,c)=>sum+(c.heading.props.colSpan??1),0)+(selectable||leadingHeader?1:0)}>No matching rows.</td></tr>}

    </tbody>
    </table>
    {record && <RowDetails row={record} headers={headers} title={detailTitle?translate(detailTitle):caption??translate('Row details')} close={()=>setRecordKey(null)}/>}
  </>;
}

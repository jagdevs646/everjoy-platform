import { Children, Fragment, cloneElement, isValidElement, useLayoutEffect, useRef, useState, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { translate, uiLocale } from './i18n';
import { Button, IconButton } from './ui';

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
type Cell = {children?:ReactNode; 'aria-hidden'?:boolean|string};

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
};

// Key paged tables by filter (never page). When all matches are selected,
// store only explicitly unchecked keys, without downloading the whole dataset.
export function AdminTable({ selectable=true, detailTitle, children: rows, headers, caption, className = '', total = rows.length, offset = 0, customers, loading }: Props) {
  const [recordKey, setRecordKey] = useState<string|null>(null);
  const record = recordKey === null ? undefined : rows.find(row=>String(row.key)===recordKey);
  const [selection, setSelection] = useState({ all: false, keys: new Set<string>() });
  const keys = rows.map(row => String(row.key));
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
    {selectable && count > 0 && <div className="table-selection">
      <span role="status">{count.toLocaleString(uiLocale())} {translate('selected')}</span>
      {checked && total > rows.length && count < total && <Button size="sm" disabled={loading} onClick={() => select(true)}>
        {customers ? translate('Select all {value1} matching customers', { value1: total.toLocaleString(uiLocale()) })
          : translate('Select all {value1} matching rows', { value1: total.toLocaleString(uiLocale()) })}
      </Button>}
      <Button size="sm" tone="plain" onClick={() => select(false)}>{translate('Clear')}</Button>
    </div>}
    <table className={className}>
      {caption && <caption>{caption}</caption>}
      <thead><tr>{selectable && <PageCheck checked={checked} mixed={shown > 0 && !checked} disabled={loading || !keys.length}
        onChange={on => toggle(keys, on)} />}{headers}</tr></thead>
      <tbody>{rows.map((row, i) => {
        const key = keys[i];
        const on = selected(key);
        return cloneElement(row, {
          className: [row.props.className, on && 'sel'].filter(Boolean).join(' '),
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
          </td>, row.props.children);
      })}</tbody>
    </table>
    {record && <RowDetails row={record} headers={headers} title={detailTitle?translate(detailTitle):caption??translate('Row details')} close={()=>setRecordKey(null)}/>}
  </>;
}

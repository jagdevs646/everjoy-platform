import { cloneElement, useState, type ReactElement, type ReactNode } from 'react';
import { translate, uiLocale } from './i18n';
import { Button } from './ui';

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

type Row = ReactElement<{ className?: string; children: ReactNode }, 'tr'>;
type Props = {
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
export function AdminTable({ children: rows, headers, caption, className = '', total = rows.length, offset = 0, customers, loading }: Props) {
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
    {count > 0 && <div className="table-selection">
      <span role="status">{count.toLocaleString(uiLocale())} {translate('selected')}</span>
      {checked && total > rows.length && count < total && <Button size="sm" disabled={loading} onClick={() => select(true)}>
        {customers ? translate('Select all {value1} matching customers', { value1: total.toLocaleString(uiLocale()) })
          : translate('Select all {value1} matching rows', { value1: total.toLocaleString(uiLocale()) })}
      </Button>}
      <Button size="sm" tone="plain" onClick={() => select(false)}>{translate('Clear')}</Button>
    </div>}
    <table className={className}>
      {caption && <caption>{caption}</caption>}
      <thead><tr><PageCheck checked={checked} mixed={shown > 0 && !checked} disabled={loading || !keys.length}
        onChange={on => toggle(keys, on)} />{headers}</tr></thead>
      <tbody>{rows.map((row, i) => {
        const key = keys[i];
        const on = selected(key);
        return cloneElement(row, { className: [row.props.className, on && 'sel'].filter(Boolean).join(' ') },
          <td className="check-col" onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
            <input type="checkbox" checked={on} disabled={loading}
              aria-label={translate('Select row {value1}', { value1: offset + i + 1 })}
              onChange={e => toggle([key], e.target.checked)} />
          </td>, row.props.children);
      })}</tbody>
    </table>
  </>;
}

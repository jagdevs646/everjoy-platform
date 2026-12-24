import {createPortal} from 'react-dom';
import {createContext,useContext,useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {emptyTableView,tableQueryString,type ColumnRule,type TableView} from '../shared/table-view';
import {Button,Field,IconButton} from './ui';

const TableScope=createContext('');
export function TableScopeProvider({scope,children}:{scope:string;children:ReactNode}){
  return <TableScope.Provider value={scope}>{children}</TableScope.Provider>;
}

export function useTableView(id:string){
  const scope=useContext(TableScope);
  const key='everjoy:table:'+scope+':'+id;
  const [view,setView]=useState<TableView>(()=>{
    if(!scope)return emptyTableView();
    try {
      const saved=JSON.parse(localStorage.getItem(key)||'null') as TableView|null;
      if(saved && Array.isArray(saved.hidden) && Array.isArray(saved.order) && saved.filters)return saved;
    } catch { /* Use the standard view if preferences are inaccessible. */ }
    return emptyTableView();
  });
  function save(next:TableView){
    try { localStorage.setItem(key,JSON.stringify(next));return true; }
    catch {return false;}
  }
  function reset(){
    try {localStorage.removeItem(key);} catch { /* The current view can still reset. */ }
    setView(emptyTableView());
  }
  return {enabled:!!scope,view,setView,save,reset,query:tableQueryString(view)};
}
export type TableController=ReturnType<typeof useTableView>;
export type TableColumn={key:string;label:string;optional:boolean;configurable:boolean};

export function orderedColumns<T extends TableColumn>(columns:T[],order:string[]){
  const priority=new Map(order.map((key,index)=>[key,index]));
  return [...columns].sort((a,b)=>(priority.get(a.key)??Infinity)-(priority.get(b.key)??Infinity));
}

function TableDialog({title,close,children,footer}:{title:string;close:()=>void;children:ReactNode;footer?:ReactNode}){
  const ref=useRef<HTMLDialogElement>(null);
  useLayoutEffect(()=>{
    const dialog=ref.current!;
    dialog.showModal();
    return ()=>dialog.close();
  },[]);
  return createPortal(<dialog className="table-record column-dialog" aria-label={title} ref={ref}
    onCancel={event=>{event.preventDefault();close();}} onKeyDown={event=>{if(event.key==='Escape')event.stopPropagation();}}
    onClick={event=>{if(event.target===event.currentTarget)close();}}>
    <header><h2>{title}</h2><IconButton icon="x" label="Close" onClick={close}/></header>
    <div className="column-dialog-body">{children}</div>
    {footer&&<footer className="column-dialog-footer">{footer}</footer>}
  </dialog>,document.body);
}

const filterModes:[ColumnRule['mode'],string][]=[['contains','Contains'],['equals','Equals'],['blank','Is blank'],['filled','Is not blank']];

export function ColumnMenu({column,table,close}:{column:TableColumn;table:TableController;close:()=>void}){
  const {view,setView}=table;
  const [rule,setRule]=useState<ColumnRule>(view.filters[column.key]??{mode:'contains',value:''});
  const [direction,setDirection]=useState<''|'asc'|'desc'>(view.sort?.key===column.key?view.sort.direction:'');
  const needsValue=rule.mode==='contains'||rule.mode==='equals';
  function apply(clear=false){
    const filters={...view.filters};
    if(clear||needsValue&&!rule.value.trim())delete filters[column.key];
    else filters[column.key]={...rule,value:rule.value.trim()};
    const sort=clear||!direction?(view.sort?.key===column.key?undefined:view.sort):{key:column.key,direction};
    setView({...view,filters,sort});
    close();
  }
  return <TableDialog title={column.label+' · Filter and sort'} close={close}>
    <form className="stack" onSubmit={event=>{event.preventDefault();apply();}}>
      <Field label="Sort"><select value={direction} onChange={event=>setDirection(event.target.value as typeof direction)}>
        <option value="">Default order</option><option value="asc">Ascending</option><option value="desc">Descending</option>
      </select></Field>
      <Field label="Filter"><select value={rule.mode} onChange={event=>setRule({...rule,mode:event.target.value as ColumnRule['mode']})}>
        {filterModes.map(([key,label])=><option value={key} key={key}>{label}</option>)}
      </select></Field>
      {needsValue&&<Field label="Filter value"><input maxLength={120} value={rule.value} onChange={event=>setRule({...rule,value:event.target.value})}/></Field>}
      <div className="btn-pair"><Button type="submit" tone="primary">Apply</Button><Button type="button" onClick={()=>apply(true)}>Clear column</Button></div>
    </form>
  </TableDialog>;
}

export function CustomizeTable({columns,table,close,scope,scopeFields,applyScope,resetScope}:{columns:TableColumn[];table:TableController;
  close:()=>void;scope?:Record<string,string>;scopeFields?:Record<string,string>;applyScope?:(value:Record<string,string>)=>void;resetScope?:()=>void}){
  const [draft,setDraft]=useState({...table.view,scope});
  const [drag,setDrag]=useState<string>();
  const [notice,setNotice]=useState('');
  const [search,setSearch]=useState('');
  const list=orderedColumns(columns,draft.order);
  const shown=list.filter(column=>column.label.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  const enabled=(c:TableColumn)=>!draft.hidden.includes(c.key) && (!c.optional || draft.order.includes(c.key));
  const visible=list.filter(enabled).length;
  function toggle(c:TableColumn){
    const turningOn=!enabled(c);
    const optionalHidden=list.filter(x=>x.optional && !enabled(x) && x.key!==c.key).map(x=>x.key);
    setDraft({...draft,
      hidden:turningOn?[...new Set([...draft.hidden.filter(key=>key!==c.key),...optionalHidden])]:[...new Set([...draft.hidden,...optionalHidden,c.key])],
      order:list.map(x=>x.key),
    });
  }
  function move(from:string,to:string){
    const order=list.map(c=>c.key);
    if(from===to || !order.includes(from) || !order.includes(to))return;
    const end=order.indexOf(to);
    order.splice(order.indexOf(from),1);
    order.splice(end,0,from);
    setDraft({...draft,order,hidden:[...new Set([...draft.hidden,...list.filter(c=>c.optional && !enabled(c)).map(c=>c.key)])]});
  }
  const active=list.filter(c=>draft.filters[c.key]);
  function apply(save:boolean){
    table.setView(draft);
    if(draft.scope)applyScope?.(draft.scope);
    if(save&&!table.save(draft)){setNotice('Your browser could not save this default.');return;}
    close();
  }
  return <TableDialog title="Customize table" close={close} footer={<div className="btn-pair">
    <Button type="button" tone="primary" onClick={()=>apply(false)}>Apply</Button>
    <Button type="button" onClick={()=>apply(true)}>Save as default</Button>
    <Button type="button" tone="plain" onClick={()=>{table.reset();resetScope?.();close();}}>Restore standard view</Button>
  </div>}>
    <div className="stack">
      <p className="muted">Choose visible columns. Drag to reorder or use the arrow buttons.</p>
      <input type="search" aria-label="Find a column" placeholder="Find a column" value={search} onChange={event=>setSearch(event.target.value)}/>
      <ul className="column-options">{shown.map((c,index)=><li key={c.key} draggable
        onDragStart={event=>{setDrag(c.key);event.dataTransfer.setData('text/plain',c.key);}}
        onDragEnd={()=>setDrag(undefined)} onDragOver={event=>{if(drag)event.preventDefault();}}
        onDrop={event=>{event.preventDefault();if(drag)move(drag,c.key);setDrag(undefined);}}>
        <label><input type="checkbox" checked={enabled(c)} disabled={enabled(c)&&visible===1} onChange={()=>toggle(c)}/>{c.label}</label>
        <button type="button" className="icon-btn" aria-label={'Move '+c.label+' up'} disabled={index===0} onClick={()=>move(c.key,shown[index-1].key)}>↑</button>
        <button type="button" className="icon-btn" aria-label={'Move '+c.label+' down'} disabled={index===shown.length-1} onClick={()=>move(c.key,shown[index+1].key)}>↓</button>
      </li>)}{!shown.length&&<li>No matching columns.</li>}</ul>
      <div className="row-between"><b>Default filter and sort</b>
        <Button type="button" size="sm" onClick={()=>setDraft({...draft,filters:{},sort:undefined})}>Clear column filters and sort</Button></div>
      <div className="column-sort-options">
        <Field label="Sort by"><select value={draft.sort?.key??''} onChange={event=>setDraft({...draft,sort:event.target.value?{key:event.target.value,direction:draft.sort?.direction??'asc'}:undefined})}>
          <option value="">Default order</option>{list.filter(c=>c.configurable).map(c=><option key={c.key} value={c.key}>{c.label}</option>)}
        </select></Field>
        {draft.sort&&<Field label="Direction"><select value={draft.sort.direction} onChange={event=>setDraft({...draft,sort:{key:draft.sort!.key,direction:event.target.value as 'asc'|'desc'}})}>
          <option value="asc">Ascending</option><option value="desc">Descending</option>
        </select></Field>}
      </div>
      {active.map(c=><div className="row-between" key={c.key}><small>{c.label} · {filterModes.find(([key])=>key===draft.filters[c.key].mode)?.[1]} {draft.filters[c.key].value}</small>
        <Button type="button" size="sm" onClick={()=>setDraft({...draft,filters:Object.fromEntries(Object.entries(draft.filters).filter(([key])=>key!==c.key))})}>Remove</Button></div>)}
      {draft.scope&&scopeFields&&<div className="column-sort-options">{Object.entries(scopeFields).map(([key,label])=><Field key={key} label={label}>
        <input type="date" value={draft.scope?.[key]??''} onChange={event=>setDraft({...draft,scope:{...draft.scope,[key]:event.target.value}})}/>
      </Field>)}</div>}
      {notice&&<p role="status">{notice}</p>}
    </div>
  </TableDialog>;
}

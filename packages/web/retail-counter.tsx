import {states} from '../shared/billing';
import { retailLabel, useEmployee } from './employee';
import { CustomerAccess, DeliveryQueue } from './delivery-queue';
import type { Booking } from './delivery';
import { AdminTable } from './admin-table';
import { GridFrame, useGrid } from './grid';
import { translate } from './i18n';
import { CustomerClaimButton } from './customer-claim';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { api, ApiError, Order, Service } from './api';
import { blankLine, InvoiceItems, InvoiceLine, InvoiceQuote, InvoiceSummary } from './invoice';
import { plural, requestId, rupees, useFormAction, useLoad, when } from './lib';
import { DefaultBasketCard, OpsSettings } from './ops';
import { Scanner, Button, Empty, ErrorNote, Field, Loading, Segmented, Sheet, StatusPill, Switch, UpiQr } from './ui';

type Contact = { name:string; mobile:string; address:string };
type Customer = Contact & { user_id:number; customerProof?:string; orders:number; email?:string; created_at:string; last_login?:string; logins:number; rating:number|null; active:number; support?:string; can_support?:boolean; account_type:'GUEST'|'CUSTOMER' };
const status=(c:Customer)=>c.account_type==='GUEST'?'Walk-in':c.active?'Active':'On hold';
const rating=(c:Customer)=>c.rating==null?'–':Number(c.rating).toFixed(1)+' ★';
const emptyContact = (mobile=''):Contact => ({ name:'', mobile, address:'' });
const validContact = (c:Contact) => c.name.trim().length >= 2 && /^\d{10}$/.test(c.mobile) && c.address.trim().length >= 2;

function mobileDigits(value: string) {
  const digits = value.replace(/\D/g, '');
  return /^91\d{10}$/.test(digits) ? digits.slice(2) : digits.slice(0, 10);
}

function ContactFields({contact,change,locked=false,lockMobile=false}:{
  contact:Contact; change:(c:Contact)=>void; locked?:boolean; lockMobile?:boolean;
}) {
  return <div className="stack">
    <Field label={translate("Mobile")}><input type="tel" inputMode="numeric" pattern="[0-9]{10}" autoComplete="off" required readOnly={lockMobile} value={contact.mobile}
      onChange={e=>change({...contact,mobile:mobileDigits(e.target.value)})}/></Field>
    <Field label={translate("Name")}><input required minLength={2} maxLength={80} autoCapitalize="words" readOnly={locked} value={contact.name}
      onChange={e=>change({...contact,name:e.target.value})}/></Field>
    <Field label={translate("Address")}><textarea required minLength={2} maxLength={300} readOnly={locked} value={contact.address}
      onChange={e=>change({...contact,address:e.target.value})}/></Field>
  </div>;
}

function CustomerDirectory({ query, type, onPick }: { query: string; type: string; onPick: (customer: Customer) => void }) {
  const grid = useGrid('customers', [], { height:'compact' });
  const list = useLoad(() => api<{rows: Customer[]; total: number}>(
    `/ops/customers?browse=1&account_tag=${type}&q=${encodeURIComponent(query)}&limit=${grid.size}&offset=${grid.offset}`
  ), [grid.size, grid.offset]);
  if (!list.data) return list.error ? <ErrorNote error={list.error} retry={list.reload}/> : <Loading/>;
  const {rows, total} = list.data;
  if (!total) return <p className="muted">{query ? translate("No matching customers.") : translate("No customers yet.")}</p>;
  return <GridFrame grid={grid} total={total} shown={rows.length} scrollLabel={translate('Customers')}>
    <AdminTable className="ledger customer-ledger" customers total={total} offset={grid.offset} loading={list.loading} headers={<>
      <th>{translate('Name')}</th><th>{translate('Mobile phone')}</th><th>{translate('Address')}</th><th>Customer type</th>
      <th>Email</th><th>Created</th><th>Logins</th><th>Last login</th><th>Orders</th><th>Avg. rating</th><th>Status</th><th>Actions</th>
    </>}>
      {rows.map(c => <tr key={c.user_id} tabIndex={0} onClick={() => onPick(c)} onKeyDown={e => e.key === 'Enter' && onPick(c)}>
        <td><b>{c.name}</b></td><td>{c.mobile}</td><td>{c.address}</td><td>{retailLabel(c.account_type)}</td>
        <td>{c.email||'–'}</td><td>{when(c.created_at,'date')}</td><td>{c.logins}</td><td>{c.last_login?when(c.last_login,'short'):'–'}</td>
        <td>{c.orders}</td><td>{rating(c)}</td><td>{status(c)}</td>
        <td><Button size="sm" onClick={e=>{e.stopPropagation();onPick(c);}}>Open</Button></td>
      </tr>)}
    </AdminTable>
  </GridFrame>;
}

/** Changing the search mounts a fresh result list so old network replies cannot repopulate it. */
function Matches({query,account,onPick}:{query:string;account?:Customer['account_type'];onPick:(c:Customer)=>void}) {
  const d=useLoad(()=>api<{rows:Customer[]}>('/ops/customers?q='+encodeURIComponent(query)+(account?'&account='+account:'')),[]);
  if(!d.data) return d.error?<ErrorNote error={d.error} retry={d.reload}/>:<Loading/>;
  const rows=d.data.rows;
  return rows.length ? <ul className="suggest retail-matches">{rows.map(c=><li key={c.user_id}>
    <button type="button" onClick={()=>onPick(c)}><b>{c.name}</b><span>{c.mobile} · {plural(c.orders,'order')}</span>
      {c.address && <small>{c.address}</small>}</button></li>)}</ul>
    : <p className="muted">{query?translate("No matching customers."):translate("No customers yet.")}</p>;
}

function FindCustomer({account,onPick,onNew,browse=false}:{browse?:boolean;account?:Customer['account_type'];onPick:(c:Customer)=>void;onNew?:(mobile:string)=>void}) {
  const [query,setQuery]=useState('');
  const [type,setType]=useState('');
  const [search,setSearch]=useState('');
  useEffect(()=>{const timer=setTimeout(()=>setSearch(query.trim()),180);return ()=>clearTimeout(timer);},[query]);
  const trimmed=query.trim();
  return <div className="stack">
    <Field label={translate("Search by name or mobile")}><input type="search" value={query} autoComplete="off" onChange={e=>setQuery(e.target.value)}/></Field>
    {browse && <Field label="Retail B2C"><select value={type} onChange={e=>setType(e.target.value)}>
      <option value="">All customers</option>
      <option value="retail">{retailLabel('CUSTOMER')}</option>
      <option value="walk_in">{retailLabel('GUEST')}</option>
    </select></Field>}
    {onNew && <Button type="button" icon="plus" onClick={()=>onNew(/^\d{10}$/.test(query.trim())?query.trim():'')}>{translate("New customer")}</Button>}
    {trimmed.length < 2 && !browse
      ? <p className="muted">{translate("Type at least two characters to find a customer.")}</p>
      : search===trimmed && (browse ? <CustomerDirectory key={type+":"+search} type={type} query={search} onPick={onPick}/>
        : <Matches key={search} query={search} account={account} onPick={onPick}/>)}
  </div>;
}

function useMobileLookup(mobile:string,enabled:boolean) {
  const [match,setMatch]=useState<{mobile:string;customer?:Customer;error?:string}>();
  const [attempt,setAttempt]=useState(0);
  useEffect(()=>{
    let active=true;
    if(!enabled || !/^\d{10}$/.test(mobile)) return;
    api<{rows:Customer[]}>('/ops/customers?q='+mobile).then(result=>{
      if(active) setMatch({mobile,customer:result.rows.find(c=>c.mobile===mobile)});
    }).catch((e:Error)=>{if(active) setMatch({mobile,error:e.message});});
    return ()=>{active=false;};
  },[mobile,enabled,attempt]);
  return {
    result: enabled && match?.mobile===mobile ? match : undefined,
    retry:()=>{setMatch(undefined);setAttempt(count=>count+1);},
  };
}

export function CustomersList({openOrder,showHeading=true,browse=false}:{openOrder:(id:number)=>void;showHeading?:boolean;browse?:boolean}) {
  const {can}=useEmployee();
  const [selected,setSelected]=useState<Customer|null>(null);
  const [adding,setAdding]=useState<string|null>(null);
  const [version,setVersion]=useState(0);
  const requests=useLoad(()=>browse?api<{rows:Customer[]}>('/ops/retail/support'):Promise.resolve({rows:[] as Customer[]}),[version],{every:30000});
  return <section className="stack retail-directory">
    {showHeading && <h1>{translate("Customers")}</h1>}
    {requests.error && <ErrorNote error={requests.error} retry={requests.reload}/>}
    {!!requests.data?.rows.length && <section className="ad-card stack"><h2>Support requests</h2>
      {requests.data.rows.map(c=><Button key={c.user_id} onClick={()=>setSelected(c)}>{c.name} · {c.support}</Button>)}</section>}
    <FindCustomer key={version} browse={browse} onPick={setSelected} onNew={can('create')?setAdding:undefined}/>
    {adding!==null && <NewCustomer mobile={adding} close={()=>setAdding(null)} done={c=>{setAdding(null);setSelected(c);setVersion(v=>v+1);}}/>}
    {selected && <CustomerProfile admin={browse} key={selected.user_id} selected={selected} close={()=>{setSelected(null);setVersion(v=>v+1);}} openOrder={id=>{setSelected(null);openOrder(id);}}/>}
  </section>;
}

function NewCustomer({mobile,close,done}:{mobile:string;close:()=>void;done:(c:Customer)=>void}) {
  const [contact,setContact]=useState(()=>emptyContact(mobile));
  const {busy,error,submit}=useFormAction();
  const {result:match,retry}=useMobileLookup(contact.mobile,true);
  async function save(e:FormEvent) {
    e.preventDefault();
    if(match?.customer) {done(match.customer);return;}
    if(!validContact(contact) || !match || match.error) return;
    const c=await submit(()=>api<Customer>('/ops/customers',{body:contact}),translate("Customer added"));
    if(c) done(c);
  }
  return <Sheet title={translate("New customer")} onClose={close}><form className="stack" onSubmit={save}>
    {match?.customer ? <><p>{match.customer.name}{" "}{translate("already uses")}{" "}{contact.mobile}.</p><Button tone="primary">{translate("Open customer")}</Button></> : <>
      <ContactFields contact={contact} change={setContact}/>
      {match?.error && <ErrorNote error={match.error} retry={retry}/>}
      {error && <ErrorNote error={error}/>}
      <Button tone="primary" busy={busy} disabled={!validContact(contact) || !match || !!match.error}>{translate("Add customer")}</Button></>}
  </form></Sheet>;
}

function CustomerProfile({selected,close,openOrder,admin}:{admin:boolean;selected:Customer;close:()=>void;openOrder:(id:number)=>void}) {
  const {can}=useEmployee();
  const [page,setPage]=useState(0);
  const history=useLoad(()=>!can('orders')?Promise.resolve({rows:[] as Order[],total:0}):api<{rows:Order[];total:number}>(`/ops/orders?customerId=${selected.user_id}&limit=20&offset=${20*page}`),[page]);
  return <Sheet title={selected.name} onClose={close}><div className="stack">
    <dl className="facts">
      <div><dt>{translate("Mobile")}</dt><dd><a href={'tel:'+selected.mobile}>{selected.mobile}</a></dd></div>
      <div><dt>{translate("Address")}</dt><dd>{selected.address || translate("No address on file")}</dd></div>
      <div><dt>{translate("Account")}</dt><dd>{retailLabel(selected.account_type)}</dd></div>
    </dl>
    {admin && can('edit','delivery') && selected.account_type==='CUSTOMER' && <CustomerAccess id={selected.user_id}/>}
    {selected.account_type==='CUSTOMER' && <AccountSupport id={selected.user_id} admin={admin} close={close}/>}
    {can("orders") && <h2>{translate("Order history")}</h2>}
    {can('edit') && selected.account_type==='GUEST' && <CustomerClaimButton key={selected.user_id} id={selected.user_id}/>}
    {!can('orders') ? null : !history.data ? history.error ? <ErrorNote error={history.error} retry={history.reload}/> : <Loading/> :
      history.data.rows.length ? <ul className="suggest">{history.data.rows.map(o=><li key={o.id}><button onClick={()=>openOrder(o.id)}>
        <b>{o.order_no}</b><span>{when(o.received_at,'date')} · {rupees(o.amount)}</span><StatusPill status={o.status} delivery={o.delivery_state}/></button></li>)}</ul>
      : <p>{translate("No orders yet.")}</p>}
    {history.data && history.data.total>20 && <div className="btn-pair">
      <Button disabled={!page} onClick={()=>setPage(p=>p-1)}>{translate("Previous")}</Button>
      <Button disabled={(page+1)*20>=history.data.total} onClick={()=>setPage(p=>p+1)}>{translate("Next")}</Button>
    </div>}
  </div></Sheet>;
}

export function RetailCounter({bookings,settings,services,onCreated,openOrder}:{bookings:boolean;openOrder:(id:number)=>void;settings:OpsSettings;services:Service[];onCreated:(o:Order)=>void}) {
  const [account,setAccount]=useState<Customer['account_type']>('CUSTOMER');
  const [customer,setCustomer]=useState<Customer|null>(null);
  const [booking,setBooking]=useState<Booking>();
  const chooseAccount = (type:Customer['account_type']) => {
    setCustomer(null);
    setBooking(undefined);setAccount(type);
  };
  return <div className="sf-page">
    <div className="row-between"><h1>{bookings?"Bookings":translate("New order")}</h1>{customer && <Button size="sm" onClick={()=>{setCustomer(null);setBooking(undefined);}}>{bookings?"Back to bookings":translate("Change customer")}</Button>}</div>
    {bookings && !customer && <DeliveryQueue openOrder={openOrder} receive={async b=>{
      const c=await api<Customer>('/ops/customers/'+b.user_id);
      setBooking(b);setCustomer(c);setAccount('CUSTOMER');
    }}/>}
    {booking && <p>{translate('Home pickup')} · {booking.address} · {booking.service_name} {booking.instructions}</p>}
    {!bookings && <div className="retail-choices" role="group" aria-label={translate("Customer type")}>
      <Button size="lg" icon="users" tone={account==='CUSTOMER'?'primary':'quiet'} aria-pressed={account==='CUSTOMER'} onClick={()=>chooseAccount('CUSTOMER')}>{translate("Registered customer")}</Button>
      <Button size="lg" icon="plus" tone={account==='GUEST'?'primary':'quiet'} aria-pressed={account==='GUEST'} onClick={()=>chooseAccount('GUEST')}>{translate("Unregistered customer")}</Button>
    </div>}
    {!bookings && account==='CUSTOMER' && !customer && <ScanCustomer pick={setCustomer}/>}
    {(account==='GUEST' || customer) && <div className="stack">
      {account==='GUEST' && !customer && <details><summary>{translate("Find a returning customer")}</summary><FindCustomer account="GUEST" onPick={setCustomer}/></details>}
      <RetailOrderForm booking={booking} key={customer?.user_id || 'new'} settings={settings} services={services} customer={customer} onCreated={onCreated}/>
    </div>}
  </div>;
}

function RetailOrderForm({settings,services,customer,onCreated,booking}:{booking?:Booking;settings:OpsSettings;services:Service[];customer:Customer|null;onCreated:(o:Order)=>void}) {
  const [contact,setContact]=useState<Contact>(customer || emptyContact());
  const {result:lookup,retry}=useMobileLookup(contact.mobile,!customer);
  const matched=customer || lookup?.customer;
  const registered=matched?.account_type==='CUSTOMER';
  const [prefilled,setPrefilled]=useState('');
  useEffect(()=>{
    if(!customer && matched && !registered && prefilled!==matched.mobile) {
      setContact({name:matched.name,address:matched.address,mobile:matched.mobile});setPrefilled(matched.mobile);
    }
  },[customer,matched,prefilled,registered]);
  const [items,setItems]=useState<InvoiceLine[]>(()=>[blankLine(booking?.service_id??services[0]?.id)]);
  const [express,setExpress]=useState(false);
  const [paymentMode,setPaymentMode]=useState<'CASH'|'UPI'>('CASH');
  const [paymentAt,setPaymentAt]=useState<'BOOKING'|'PICKUP'>(booking?'PICKUP':'BOOKING');
  const [paidNow,setPaidNow]=useState(false);
  const [buyer,setBuyer]=useState({place:'',billingName:'',billingAddress:'',buyerGstin:''});
  const [tag,setTag]=useState('');
  const [note,setNote]=useState('');
  const rid=useRef(requestId());
  const pending=useRef(false);
  const [refreshQuote,setRefreshQuote]=useState(0);
  const {busy,error,submit}=useFormAction();
  const [price,setPrice]=useState<{params:string;quote?:InvoiceQuote;error?:string}>();
  const canQuote=(!registered || !!(booking || customer?.customerProof)) && validContact(contact) && (!!customer || (!!lookup && !lookup.error && (!matched || prefilled===matched.mobile))) && items.length>0 && items.every(line=>{
    const svc=services.find(s=>s.id===line.serviceId);
    return svc && line.clothesCount>0 && (svc.unit!=='KG' || line.weightKg>0) && (!svc.garment_rates?.length || !!line.garment);
  });
  useEffect(()=>setPaidNow(false),[items,express,contact.mobile,refreshQuote]);
  const payload=JSON.stringify({...contact,bookingId:booking?.id,items,express,paymentMode,paymentAt,...buyer,paidNow:paymentAt==="BOOKING" && paidNow,note,tagNo:tag});
  const params=canQuote?payload:'';
  const validPrice=price?.params===params ? price : undefined;
  useEffect(()=>{
    if(!params) return;
    let active=true;
    const timer=setTimeout(()=>api<InvoiceQuote>('/ops/retail/quote',{body:JSON.parse(params)})
      .then(quote=>{if(active)setPrice({params,quote});})
      .catch((e:Error)=>{if(active)setPrice({params,error:e.message});}),200);
    return ()=>{active=false;clearTimeout(timer);};
  },[params,refreshQuote]);
  async function save(e:FormEvent) {
    e.preventDefault();
    if(!validPrice?.quote || pending.current) return;
    pending.current=true;
    try {
      const order=await submit(async()=>{
        try { return await api<Order>('/ops/retail/orders',{body:{...JSON.parse(payload),customerProof:customer?.customerProof,quotedAmount:validPrice.quote!.amount,requestId:rid.current}}); }
        catch (e) {
          if (e instanceof ApiError && e.details?.code==='PRICE_CHANGED') {
            setPrice(undefined);
            setRefreshQuote(n=>n+1);
          }
          throw e;
        }
      });
      if(order) onCreated(order);
    } finally {pending.current=false;}
  }
  if(!services.length) return <Empty title={translate("No services available")} icon="washer">{translate("Add an active service in Rules & pricing.")}</Empty>;
  return <form className="retail-order" onSubmit={save}>
    <fieldset className="retail-form stack" disabled={busy}>
      {booking ? <p><b>{contact.name}</b> · {contact.mobile}</p> : <ContactFields contact={contact} change={next=>{
        if(next.mobile!==contact.mobile && prefilled) {
          setContact(emptyContact(next.mobile));
          setPrefilled('');
        } else setContact(next);
      }} locked={registered} lockMobile={!!customer}/>}
      {registered && !customer && <p>{translate("Choose Registered customer and scan the customer’s Everjoy ID to take this order.")}</p>}
      {matched && !registered && !customer && <p>{translate("Returning customer")} · {matched.name}</p>}
      {lookup?.error && <ErrorNote error={lookup.error} retry={retry}/>}
      <InvoiceItems services={services} items={items} onChange={setItems}
        basket={<DefaultBasketCard value={tag} onChange={setTag} required={settings.card_required} />}/>
      {settings.express_enabled && <Switch label={'Express · '+rupees(settings.express_fee)} checked={express} onChange={setExpress}/>}
      <Field label={translate("Note (optional)")}><input value={note} maxLength={200} onChange={e=>setNote(e.target.value)}/></Field>
    </fieldset>
    <aside className="retail-bill stack" aria-label={translate("Invoice and payment")}>
      <InvoiceSummary quote={validPrice?.quote ?? null}/>
      {(validPrice?.error || error) && <ErrorNote error={validPrice?.error || error}/>}
      <details className="stack"><summary>Billing address &amp; place of supply</summary>
        <Field label="Place of supply"><select value={buyer.place} onChange={e=>setBuyer({...buyer,place:e.target.value})}>
          <option value="">Buyer GSTIN state or outlet state</option>
          {Object.entries(states).sort().map(([k,v])=><option key={k} value={k}>{k} · {v}</option>)}
        </select></Field>
        <Field label="Bill to"><input maxLength={120} placeholder={contact.name} value={buyer.billingName} onChange={e=>setBuyer({...buyer,billingName:e.target.value})}/></Field>
        <Field label="Billing address with PIN"><textarea maxLength={300} placeholder={contact.address} value={buyer.billingAddress} onChange={e=>setBuyer({...buyer,billingAddress:e.target.value})}/></Field>
        <Field label="Buyer GSTIN (if registered)"><input maxLength={15} value={buyer.buyerGstin} onChange={e=>setBuyer({...buyer,buyerGstin:e.target.value.toUpperCase()})}/></Field>
      </details>
      <strong>Collect payment at</strong>
      <Segmented label="Collect payment at" value={paymentAt} onChange={v=>{setPaymentAt(v);setPaidNow(false)}} options={[{value:'BOOKING',label:'Booking'},{value:'PICKUP',label:'Pickup'}]}/>
      {paymentAt==='PICKUP'?<p>Open payment when the customer collects clean laundry.</p>:<>
      <Segmented label={translate("Payment mode")} value={paymentMode} onChange={v=>{setPaymentMode(v);setPaidNow(false)}} options={[{value:'CASH',label:'Cash'},{value:'UPI',label:'UPI'}]}/>
      {paymentMode==='UPI' && validPrice?.quote && <UpiQr amount={validPrice.quote.amount} note="Laundry invoice" size={156}/>}
      {registered && paymentMode==='UPI' && !paidNow && <p>Taking the order opens UPI on the customer’s Home screen for 10 minutes. Verify the credit in your merchant account before recording payment.</p>}
      <Switch label={paymentMode==='UPI'?'Credit verified in merchant account':'Cash received'} checked={paidNow} onChange={setPaidNow}/>
      </>}
      <Button type="submit" tone="primary" busy={busy} disabled={!validPrice?.quote}>{translate("Take order")}</Button>
    </aside>
  </form>;
}

function ScanCustomer({pick}:{pick:(c:Customer)=>void}){
  const [scan,setScan]=useState(true);
  const {submit,error,busy}=useFormAction();
  const mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
  async function scanned(code:string){
    setScan(false);
    const c=await submit(()=>api<Customer>('/ops/retail/scan',{body:{code}}));
    if(c && mounted.current) pick(c);
  }
  return <section className="counter-find stack">
    {scan && <Scanner hint="Scan the customer’s Everjoy ID QR" onResult={scanned}/>}
    <Button icon="camera" busy={busy} onClick={()=>setScan(!scan)}>{scan?'Close camera':'Scan customer ID'}</Button>
    {error && <ErrorNote error={error}/>}
  </section>;
}

function AccountSupport({id,admin,close}:{id:number;admin:boolean;close:()=>void}){
  const {can}=useEmployee();
  const path='/ops/customers/'+id;
  const d=useLoad(()=>api<Customer>(path),[id]);
  const [note,setNote]=useState('');
  const [password,setPassword]=useState('');
  const {submit,error,busy}=useFormAction();
  const c=d.data;
  if(!c) return d.error?<ErrorNote error={d.error} retry={d.reload}/>:<Loading/>;
  async function act(action:string,message?:string){
    if(message && !window.confirm(message))return;
    const result=await submit(()=>api<{password?:string}>(path+'/support',{body:{action,note}}),'Saved');
    if(!result)return;
    if(action==='DELETE'){close();return;}
    setPassword(result.password||'');setNote('');await d.reload();
  }
  return <section className="stack">
    <dl className="facts">
      <div><dt>Email</dt><dd>{c.email||'–'}</dd></div>
      <div><dt>Created</dt><dd>{when(c.created_at,'date')}</dd></div>
      <div><dt>Logins</dt><dd>{c.logins}</dd></div>
      <div><dt>Last login</dt><dd>{c.last_login?when(c.last_login):'–'}</dd></div>
      <div><dt>Orders</dt><dd>{c.orders}</dd></div>
      <div><dt>Average rating</dt><dd>{rating(c)}</dd></div>
      <div><dt>Status</dt><dd>{status(c)}</dd></div>
    </dl>
    <h2>Account support</h2>
    {c.support && <p>Open request · {c.support}</p>}
    {password && <p role="status">Temporary password <strong>{password}</strong> · Valid for 7 days. Share privately after verifying identity.</p>}
    {c.can_support && can('edit') && <div className="delivery-actions">
      {!!c.active && <Button disabled={busy} onClick={()=>act('RESET','Have you verified the customer’s identity? Resetting signs them out everywhere.')}>Reset password</Button>}
      <Button disabled={busy} onClick={()=>act(c.active?'HOLD':'RESTORE',c.active?'Sign out and hold this account?':'Restore access?')}>{c.active?'Hold account':'Restore access'}</Button>
      {admin && can('delete') && <Button tone="danger" disabled={busy} onClick={()=>act('DELETE','Permanently delete '+c.name+' and saved addresses? Order records remain. This cannot be undone.')}>Delete account</Button>}
    </div>}
    {admin && can('edit') && c.support && <Button disabled={busy} onClick={()=>act('RESOLVE')}>Resolve request</Button>}
    {!admin && can('create') && !c.support && <><Field label="Request help from admin"><textarea value={note} maxLength={250} placeholder="Describe the issue without passwords or codes" onChange={e=>setNote(e.target.value)}/></Field>
      <Button disabled={busy||note.trim().length<3} onClick={()=>act('REQUEST')}>Send request</Button></>}
    {error && <ErrorNote error={error}/>}
  </section>;
}

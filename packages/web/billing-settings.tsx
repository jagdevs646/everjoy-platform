import {states,type BillingProfile} from '../shared/billing';
import {api,type Service} from './api';
import {Field,ErrorNote} from './ui';
import {useLoad} from './lib';

export function BillingSettings({p,set,rate}:{p:BillingProfile;set:(p:BillingProfile)=>void;rate:number}){
 const services=useLoad(()=>api<{rows:Service[]}>('/admin/services'),[]);
 const registered=['regular','exempt','composition'].includes(p.kind);
 const field=(key:Exclude<keyof BillingProfile,'kind'|'codes'>,label:string,max:number,required=false)=>
   <Field label={label}><input value={p[key]} maxLength={max} required={required}
     onChange={e=>set({...p,[key]:['pan','cin','gstin'].includes(key)?e.target.value.toUpperCase():e.target.value})}/></Field>;
 return <div className="stack">
  <section className="ad-card stack">
    <h2>Invoice details</h2>
    <p>These details apply to new retail orders at this outlet. Existing invoices keep their original details.</p>
    <Field label="Document type"><select value={p.kind} onChange={e=>set({...p,kind:e.target.value as BillingProfile['kind']})}>
      <option value="summary">Bill summary · setup pending</option>
      <option value="unregistered">Commercial invoice · unregistered</option>
      <option value="regular">Tax invoice · regular GST</option>
      <option value="composition">Bill of supply · composition</option>
      <option value="exempt">Bill of supply · exempt services</option>
    </select></Field>
    <p className="muted">GST rate in Payments · {rate}%. Use a single applicable rate for this outlet. Confirm classification and invoicing obligations with your accountant before issuing tax documents.</p>
    {field('legal','Legal business name',120,p.kind!=='summary')}
    {field('address','Registered address including city',300,p.kind!=='summary')}
    <div className="field-row">
      <Field label="Supplier state or union territory"><select required={p.kind!=='summary'} value={p.state} onChange={e=>set({...p,state:e.target.value})}>
        <option value="">Select state</option>{Object.entries(states).sort().map(([k,v])=><option key={k} value={k}>{k} · {v}</option>)}
      </select></Field>
      {field('pin','PIN code',6,p.kind!=='summary')}
    </div>
    {field('contact','Business phone or email',100)}
  </section>
  <section className="ad-card stack">
    <h2>Registration and services</h2>
    {field('gstin','GSTIN',15,registered)}
    {field('pan','Business PAN (optional, visible to customers)',10)}
    {field('cin','CIN for companies',21)}
    {field('sac','Default six-digit SAC',6,registered)}
    <details><summary>Service-specific SAC codes</summary>
      {services.error && <ErrorNote error={services.error}/>}
      {services.data?.rows.filter(s=>s.active).map(s=><Field key={s.id} label={s.name}>
        <input placeholder={p.sac||'Default SAC'} maxLength={6} value={p.codes[s.id]||''} onChange={e=>set({...p,codes:{...p.codes,[s.id]:e.target.value}})}/>
      </Field>)}
    </details>
    {field('signatory','Authorised signatory name',80)}
    <Field label="Invoice terms"><textarea rows={4} maxLength={500} value={p.terms} onChange={e=>set({...p,terms:e.target.value})}/></Field>
    <p className="muted">For domestic retail sales under forward charge. The PDF does not apply a digital signature or generate a GST e-invoice reference.</p>
  </section>
 </div>;
}

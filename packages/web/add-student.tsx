import { translate } from './i18n';
import {SemesterPicker} from './ops';
import { useState, type FormEvent } from 'react';
import { api, type Hostel } from './api';
import { useFormAction } from './lib';
import { Sheet, Field, ErrorNote, Button } from './ui';
export type ClaimCode = { idCardNo: string; name: string; code: string; expires: string; hasEmail?: boolean; reused?: boolean };

export function OfficeStudentForm({ hostels, close, done, endpoint="/admin/students" }: { hostels: Hostel[]; endpoint?:string; close: () => void; done: (codes: ClaimCode[]) => void }) {
  const [plan,setPlan]=useState({from:'',until:''});
  const { submit, error, busy } = useFormAction();
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const body: Record<string, string> = {};
    new FormData(e.currentTarget).forEach((v, k) => { body[k] = String(v); });
    const result = await submit(() => api<{ codes: ClaimCode[] }>(endpoint, { body }));
    if (result) done(result.codes);
  }
  const contact=<>
    <Field label={translate("Mobile (optional)")}><input name="mobile" type="tel" /></Field>
    <Field label={translate("University email (optional)")}><input name="email" type="email" /></Field>
  </>;
  const fast=endpoint==='/ops/enrol-student';
  return <Sheet className={fast?'fast-entry':''} title={translate("Add student")} onClose={close}><form className="stack" onSubmit={save}>
    <Field label={translate("ID card no.")}><input required name="idCardNo" /></Field>
    <Field label={translate("Name")}><input required name="name" /></Field>
    <Field label={translate("Hostel")}><select required name="hostelId" defaultValue=""><option value="">{translate("Choose hostel")}</option>{hostels.map(h => <option key={h.id} value={h.id}>{h.name}</option>)}</select></Field>
    <Field label={translate("Room")}><input required name="roomNo" /></Field>
    {fast ? <details><summary>Add mobile or university email (optional)</summary><div className="stack">
      {contact}
    </div></details> : contact}
    <SemesterPicker {...plan} onPick={(from,until)=>setPlan({from,until})}/>
    <div className="field-row"><Field label={translate("Plan starts")}><input name="validFrom" type="date" value={plan.from} onChange={e=>setPlan({...plan,from:e.target.value})}/></Field>
    <Field label={translate("Plan ends")}><input name="validUntil" type="date" value={plan.until} onChange={e=>setPlan({...plan,until:e.target.value})}/></Field></div>
    {error && <ErrorNote error={error} />}
    <Button tone="primary" busy={busy}>{translate("Add and issue claim code")}</Button>
  </form></Sheet>;
}

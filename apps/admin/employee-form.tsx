import { useState, type FormEvent } from 'react';
import { employeePortalRole, permissionLabels, roleDefaults, roleLabels, type EmployeeAccess, type EmployeeRole } from '../../packages/shared/access';
import { api } from '../../packages/web/api';
import { businessLabel } from '../../packages/web/employee';
import { translate } from '../../packages/web/i18n';
import { useFormAction, useLoad, when } from '../../packages/web/lib';
import { selectedWorkspace } from '../../packages/web/platform';
import { Button, ErrorNote, Field, Loading, Sheet } from '../../packages/web/ui';
import type { Place } from '../../packages/web/workspaces';
import './employee-form.css';

type Existing = EmployeeAccess & { id:number; name:string; login_id:string; mobile:string|null };
type Props = {
  person?:Existing; places:Place[]; initial?:number[]; initialEnrolment?:number[];
  close:()=>void; done:()=>void;
};

const locationFits = (kind:Place['kind'], role:EmployeeRole) =>
  role === 'STORE_MANAGER' ? kind === 'RETAIL' : role === 'CAMPUS_MANAGER' ? kind === 'CAMPUS' : true;

const membership = <T,>(previous:T[], item:T, on:boolean) => on ? [...previous,item] : previous.filter(x=>x!==item);

export function EmployeeForm({person,places,initial,initialEnrolment,close,done}:Props) {
  const [role,setRole] = useState<EmployeeRole>(person?.role_name ?? 'STORE_STAFF');
  const [permissions,setPermissions] = useState(person?.permissions ?? roleDefaults[role]);
  const [ids,setIds] = useState(initial ?? places.filter(w=>String(w.id)===selectedWorkspace()).map(w=>w.id));
  const [enrolment,setEnrolment] = useState(initialEnrolment ?? []);
  const [contact,setContact] = useState({
    name:person?.name ?? '', loginId:person?.login_id ?? '', email:person?.email ?? '', mobile:person?.mobile ?? '', password:'',
  });
  const {busy,error,submit} = useFormAction();
  const global = role==='SUPER_ADMIN';
  const portal = employeePortalRole(role);
  const admin = portal==='ADMIN';
  const locations = places.filter(w=>locationFits(w.kind,role));
  const assigned = locations.filter(w=>ids.includes(w.id));
  const campuses = assigned.filter(w=>w.kind==='CAMPUS');
  const canEnrol = !admin && permissions.includes('people') && permissions.includes('create');
  const noAccess = !permissions.includes('view') || (!admin && !permissions.includes('counter'));

  async function save(e:FormEvent) {
    e.preventDefault();
    if (global && person?.role_name !== role && !window.confirm('Give this employee full control of all current and future locations, including employee access?')) return;
    const body = {
      ...(!person ? {loginId:contact.loginId,password:contact.password,role:portal} : {}),
      name:contact.name, mobile:contact.mobile, email:contact.email.trim() || undefined,
      role_name:role, permissions, workspaces:global ? undefined : assigned.map(w=>w.id),
      enrolment:canEnrol ? campuses.filter(w=>enrolment.includes(w.id)).map(w=>w.id) : [],
    };
    const result = await submit(()=>person
      ? api('/admin/staff/'+person.id+'/access',{method:'PUT',body})
      : api('/admin/staff',{method:'POST',body}),
      person ? translate("Access saved") : translate("Account created for {value1}",{value1:contact.name}));
    if(result) done();
  }
  return <Sheet title={person ? 'Access for '+person.name : 'Add employee'} onClose={close}>
    <form className="stack employee-fields" onSubmit={save}>
      <div className="employee-grid">
        <Field label="Full name"><input required minLength={2} maxLength={80} value={contact.name} onChange={e=>setContact({...contact,name:e.target.value})}/></Field>
        <Field label="Employee ID"><input required readOnly={!!person} autoComplete="off" autoCapitalize="characters" minLength={3} maxLength={30}
          pattern="[A-Za-z0-9._\-]+" title="Use letters, numbers, dots, underscores or hyphens"
          value={contact.loginId} onChange={e=>setContact({...contact,loginId:e.target.value})}/></Field>
        <Field label={admin?'Registered email':'Email for codes and recovery'}><input type="email" autoComplete="off" required={admin}
          value={contact.email} onChange={e=>setContact({...contact,email:e.target.value})}/></Field>
        <Field label="Mobile (optional)"><input type="tel" autoComplete="off" inputMode="numeric" pattern="[0-9]{10}" maxLength={10}
          title="Enter a 10-digit mobile number" value={contact.mobile} onChange={e=>setContact({...contact,mobile:e.target.value})}/></Field>
      </div>
      {!person && <Field label="First password" hint="Use at least 8 characters. Share it privately. They’ll change it at first sign-in.">
        <input type="password" required autoComplete="new-password" minLength={8} value={contact.password} onChange={e=>setContact({...contact,password:e.target.value})}/>
      </Field>}
      <Field label="Role" hint={global ? 'Full control across every location and portal.' :
        admin ? 'Admin portal access requires an email and an authenticator app.' :
        role==='DELIVERY_STAFF' ? 'Staff portal access to assigned pickups and deliveries only.' :
        'Staff portal access using the employee ID or registered mobile.'}>
        <select value={role} onChange={e=>{
          const next = e.target.value as EmployeeRole;
          setRole(next); setPermissions(roleDefaults[next]);
          setIds(current=>current.filter(id=>places.some(place=>place.id===id && locationFits(place.kind,next))));
          setEnrolment([]);
        }}>
          {(Object.keys(roleLabels) as EmployeeRole[]).map(key=><option key={key} value={key}>{roleLabels[key]}</option>)}
        </select>
      </Field>
      {!global && <>
        <fieldset className="workspace-checks"><legend>Assigned locations</legend>
          {!locations.length && <p>Create a matching workspace before assigning this role.</p>}
          {locations.map(w=><label key={w.id}>
            <input type="checkbox" checked={ids.includes(w.id)} onChange={e=>{
              setIds(membership(ids,w.id,e.target.checked));
              if(!e.target.checked) setEnrolment(enrolment.filter(id=>id!==w.id));
            }}/>
            <span>{w.name}<small>{businessLabel(w.kind)} · {w.code}</small></span>
          </label>)}
        </fieldset>
        <details className="employee-grants">
          <summary>Permissions · {permissions.length} enabled</summary>
          <p className="muted small">Choose what they can do within the selected locations. Selecting another role restores its defaults.</p>
          <div className="employee-grid">
            {Object.entries(permissionLabels).filter(([key])=>role!=='DELIVERY_STAFF'||[...roleDefaults.DELIVERY_STAFF,'billing'].includes(key)).map(([key,label])=>
              <label key={key}>
                <input type="checkbox" checked={permissions.includes(key)} onChange={e=>setPermissions(membership(permissions,key,e.target.checked))}/>
                {label}
              </label>)}
          </div>
          <Button type="button" size="sm" onClick={()=>setPermissions(roleDefaults[role])}>Restore role defaults</Button>
        </details>
        {canEnrol && !!campuses.length && <fieldset className="workspace-checks">
          <legend>Allow adding students</legend>
          {campuses.map(w=><label key={w.id}><input type="checkbox" checked={enrolment.includes(w.id)}
            onChange={e=>setEnrolment(membership(enrolment,w.id,e.target.checked))}/>{w.name}</label>)}
        </fieldset>}
        {noAccess && <p role="alert">Without {permissions.includes('view')?'Staff portal':'View records'} this employee cannot use their portal.</p>}
      </>}
      {error && <ErrorNote error={error}/>}
      <Button type="submit" tone="primary" busy={busy} disabled={!global && !assigned.length}>{person?'Save access':'Create account'}</Button>
    </form>
  </Sheet>;
}

type LoginEvent = { portal:string; method:string; outcome:string; created_at:string };
export function LoginHistory({id}:{id:number}) {
  const list = useLoad(()=>api<{rows:LoginEvent[]}>('/admin/staff/'+id+'/logins'),[id]);
  return <details className="employee-logins">
    <summary>Sign-in history</summary>
    {list.error ? <ErrorNote error={list.error} retry={list.reload}/> : !list.data ? <Loading/> :
      list.data.rows.length ? <ul>{list.data.rows.map((event,index)=><li key={event.created_at+index}>
        <span><b>{event.portal}</b> · {event.method.replaceAll('_',' ')} · {event.outcome}</span>
        <time dateTime={event.created_at}>{when(event.created_at)}</time>
      </li>)}</ul> : <p className="muted">No sign-in activity recorded yet.</p>}
  </details>;
}

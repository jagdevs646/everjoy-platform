import { useState, type FormEvent } from 'react';
import { permissionLabels, permissionsAvailableTo, roleDefaults, roleLabels, type CustomRole, type Permission } from '../../packages/shared/access';
import { api } from '../../packages/web/api';
import { useFormAction } from '../../packages/web/lib';
import { Button, ErrorNote, Field, Sheet } from '../../packages/web/ui';

type Props = { roles: CustomRole[]; close: () => void; changed: () => void };

export function CustomRolesSheet({ roles, close, changed }: Props) {
  const [editing, setEditing] = useState<CustomRole | 'new'>();
  const { busy, error, submit } = useFormAction();
  async function remove(role: CustomRole) {
    if (!window.confirm('Delete the custom role “' + role.name + '”?')) return;
    if (await submit(() => api('/admin/staff/roles/'+role.id,{method:'DELETE'}), 'Custom role deleted')) changed();
  }
  return <Sheet title="Custom roles" onClose={close}>
    {editing ? <RoleEditor role={editing==='new' ? undefined : editing}
      key={editing==='new' ? 'new' : editing.id}
      close={() => setEditing(undefined)} done={() => { setEditing(undefined); changed(); }} /> :
      <div className="stack">
        <div className="row-between">
          <p>Set permissions once and assign the role to employees in Team & access.</p>
          <Button icon="plus" tone="primary" onClick={()=>setEditing('new')}>Create role</Button>
        </div>
        {!roles.length && <p className="muted">No custom roles yet.</p>}
        {roles.map(role => <div className="ad-card row-between" key={role.id}>
          <div><b>{role.name}</b><p className="muted small">{roleLabels[role.base_role]} · {role.assigned} assigned</p></div>
          <div className="btn-pair">
            <Button size="sm" onClick={()=>setEditing(role)}>Edit</Button>
            <Button size="sm" tone="danger" disabled={busy || role.assigned > 0}
              title={role.assigned ? 'Reassign employees before deleting' : undefined} onClick={()=>void remove(role)}>Delete</Button>
          </div>
        </div>)}
        {error && <ErrorNote error={error}/>}
      </div>}
  </Sheet>;
}

function RoleEditor({ role, done, close }: { role?:CustomRole; done:()=>void; close:()=>void }) {
  const [name, setName] = useState(role?.name ?? '');
  const [base, setBase] = useState<CustomRole['base_role']>(role?.base_role ?? 'STORE_STAFF');
  const [permissions, setPermissions] = useState<Permission[]>(role?.permissions ?? roleDefaults[base] as Permission[]);
  const { busy, error, submit } = useFormAction();
  async function save(event:FormEvent) {
    event.preventDefault();
    const body = { name, permissions, ...(role ? {} : { base_role:base }) };
    const result = await submit(() => api('/admin/staff/roles'+(role ? '/'+role.id : ''),
      {method:role ? 'PUT' : 'POST', body}), role ? 'Custom role updated' : 'Custom role created');
    if (result) done();
  }
  return <form className="stack" onSubmit={save}>
    <Field label="Role name"><input required minLength={2} maxLength={48} value={name} onChange={event=>setName(event.target.value)}/></Field>
    <Field label="Base role" hint="The base role determines the sign-in portal and location restrictions.">
      <select value={base} disabled={!!role} onChange={event=>{
        const next = event.target.value as CustomRole['base_role'];
        setBase(next);
        setPermissions(roleDefaults[next] as Permission[]);
      }}>
        {Object.entries(roleLabels).filter(([key])=>key!=='SUPER_ADMIN').map(([key,label])=><option key={key} value={key}>{label}</option>)}
      </select>
    </Field>
    <fieldset className="workspace-checks">
      <legend>Permissions</legend>
      {permissionsAvailableTo(base).map(key=><label key={key}>
        <input type="checkbox" checked={permissions.includes(key)} onChange={event=>{
          setPermissions(event.target.checked ? [...permissions,key] : permissions.filter(permission=>permission!==key));
        }}/>{permissionLabels[key]}
      </label>)}
    </fieldset>
    {(!permissions.includes('view') || (['STORE_STAFF','LAUNDRY_STAFF','DELIVERY_STAFF'].includes(base) && !permissions.includes('counter'))) &&
      <p role="status">Employees with this role need the relevant viewing and portal permissions to sign in.</p>}
    {!!role?.assigned && <p className="muted small">Permission changes apply to all {role.assigned} assigned employees. They’ll sign in again after a permission change.</p>}
    {error && <ErrorNote error={error}/>}
    <div className="btn-pair">
      <Button type="button" onClick={close}>Back to roles</Button>
      <Button type="submit" busy={busy} tone="primary">{role ? 'Save role' : 'Create role'}</Button>
    </div>
  </form>;
}

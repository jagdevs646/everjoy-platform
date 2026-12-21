import { Router } from 'express';
import { z } from 'zod';
import { isSuper, lockRoleChanges, readCustomRole, validateCustomRolePermissions } from '../access.js';
import { type AuthedRequest } from '../auth.js';
import { db, insertId } from '../db.js';
import { handle, HttpError, nowIso, parse, zId, zText } from '../util.js';
import { outsideWorkspace } from '../workspace-context.js';
import { permissionLabels, roleLabels, type CustomRole, type Permission } from '../../../packages/shared/access.js';

export const customRoles = Router();
const path = '/admin/staff/roles';
const baseRoles = (Object.keys(roleLabels) as Array<keyof typeof roleLabels>).filter(role => role !== 'SUPER_ADMIN');
const roleInput = z.object({
  name: zText(2, 48).refine(name => !Object.values(roleLabels).some(builtIn => builtIn.toLowerCase() === name.toLowerCase()), 'Choose a name different from the built-in roles.'),
  base_role: z.enum(baseRoles),
  permissions: z.array(z.enum(Object.keys(permissionLabels) as Permission[])).max(50),
});

customRoles.use(path, (req, _res, next) => {
  const user = (req as AuthedRequest).user;
  if (!user) return next(new HttpError(401, 'Please sign in.'));
  if (!isSuper(user)) return next(new HttpError(403, 'Only a Super Admin can manage custom roles.'));
  next();
});

customRoles.get(path, handle(async (_req, res) => {
  const rows = await db.all<Omit<CustomRole, 'permissions'> & {permissions:string}>(`
    SELECT r.id,r.name,r.base_role,r.permissions,
      (SELECT COUNT(*) FROM employee_access e WHERE e.custom_role_id=r.id) AS assigned
    FROM employee_custom_roles r ORDER BY lower(r.name),r.id`);
  res.json({ rows: rows.map(row => ({ ...row, permissions: JSON.parse(row.permissions) })) });
}));

async function recordRoleChange(actor: number, action: string, role: number, name: string) {
  await db.run('INSERT INTO activity(workspace_id,actor_id,action,entity,entity_id,detail,created_at) VALUES (NULL,?,?,?,?,?,?)',
    [actor, action, 'employee_role', String(role), name, nowIso()]);
}

customRoles.post(path, handle(async (req, res) => {
  const input = parse(roleInput, req.body);
  const actor = (req as AuthedRequest).user.id;
  const permissions = validateCustomRolePermissions(input.base_role, input.permissions);
  const id = await outsideWorkspace(() => db.tx(async () => {
    await lockRoleChanges(actor);
    const id = await insertId('INSERT INTO employee_custom_roles(name,base_role,permissions) VALUES (?,?,?)',
      [input.name, input.base_role, JSON.stringify(permissions)]);
    await recordRoleChange(actor, 'EMPLOYEE_ROLE_CREATED', id, input.name);
    return id;
  }));
  res.status(201).json({ id });
}));

customRoles.put(path + '/:id', handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  const input = parse(roleInput.omit({ base_role: true }), req.body);
  const actor = (req as AuthedRequest).user.id;
  await outsideWorkspace(() => db.tx(async () => {
    await lockRoleChanges(actor);
    const previous = await readCustomRole(id);
    const permissions = validateCustomRolePermissions(previous.base_role, input.permissions);
    await db.run('UPDATE employee_custom_roles SET name=?,permissions=? WHERE id=?', [input.name, JSON.stringify(permissions), id]);
    if (permissions.length !== previous.permissions.length || permissions.some(key => !previous.permissions.includes(key))) {
      await db.run('UPDATE employee_access SET permissions=? WHERE custom_role_id=?', [JSON.stringify(permissions), id]);
      await db.run('UPDATE users SET token_version=token_version+1 WHERE id IN (SELECT user_id FROM employee_access WHERE custom_role_id=?)', [id]);
    }
    await recordRoleChange(actor, 'EMPLOYEE_ROLE_UPDATED', id, input.name);
  }));
  res.json({ ok:true });
}));

customRoles.delete(path + '/:id', handle(async (req, res) => {
  const id = parse(zId, req.params.id);
  const actor = (req as AuthedRequest).user.id;
  await outsideWorkspace(() => db.tx(async () => {
    await lockRoleChanges(actor);
    const role = await readCustomRole(id);
    if (await db.get('SELECT user_id FROM employee_access WHERE custom_role_id=? LIMIT 1', [id])) {
      throw new HttpError(409, 'Reassign employees using this role before deleting it.');
    }
    await db.run('DELETE FROM employee_custom_roles WHERE id=?', [id]);
    await recordRoleChange(actor, 'EMPLOYEE_ROLE_DELETED', id, role.name);
  }));
  res.json({ ok:true });
}));

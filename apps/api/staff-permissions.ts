import { db } from './db.js';
import { workspaceId } from './workspace-context.js';

export async function migrateStaffPermissions() {
  const name = 'staff-enrollment-permission-v1';
  if (await db.get('SELECT name FROM schema_versions WHERE name=?', [name])) return;
  await db.tx(async () => {
    if (db.dialect === 'postgres') await db.run('LOCK TABLE schema_versions IN EXCLUSIVE MODE');
    if (await db.get('SELECT name FROM schema_versions WHERE name=?', [name])) return;
    await db.run('ALTER TABLE staff_workspaces ADD COLUMN can_enrol_students INTEGER NOT NULL DEFAULT 0 CHECK (can_enrol_students IN (0,1))');
    await db.run('INSERT INTO schema_versions(name) VALUES (?)', [name]);
  });
}

export async function canEnrolStudents(userId: number, campusId = workspaceId()) {
  return !!await db.get(`SELECT 1 FROM staff_workspaces sw JOIN users u ON u.id=sw.user_id
    WHERE sw.user_id=? AND sw.workspace_id=? AND sw.can_enrol_students=1 AND u.role='STAFF' AND u.active=1`, [userId,campusId]);
}

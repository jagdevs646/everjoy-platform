import { db } from './db.js';

export async function migrateStorage() {
  const version = 'private-files-and-exports-v1';
  if (await db.get('SELECT name FROM schema_versions WHERE name=?', [version])) return;
  await db.tx(async () => {
    if (db.dialect === 'postgres') {
      await db.run("SET LOCAL lock_timeout = '3s'");
      await db.run('LOCK TABLE schema_versions IN EXCLUSIVE MODE');
    }
    if (await db.get('SELECT name FROM schema_versions WHERE name=?', [version])) return;
    await db.run('ALTER TABLE files ADD COLUMN object_key TEXT');
    await db.run('ALTER TABLE files ADD COLUMN object_version TEXT');
    await db.run('ALTER TABLE files ADD COLUMN content_sha256 TEXT');
    await db.run('ALTER TABLE files ADD COLUMN byte_size INTEGER');
    await db.run(`CREATE TABLE storage_deletions (
      object_key TEXT PRIMARY KEY, object_version TEXT, created_at TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0, retry_at TEXT NOT NULL
    )`);
    await db.run(`CREATE TABLE data_export_jobs (
      id TEXT PRIMARY KEY, workspace_id INTEGER NOT NULL, owner_id INTEGER NOT NULL,
      dataset TEXT NOT NULL, start_day TEXT NOT NULL, end_day TEXT NOT NULL,
      state TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, lease_until TEXT,
      attempt TEXT, row_count INTEGER NOT NULL DEFAULT 0
    )`);
    await db.run(`CREATE TABLE data_export_chunks (
      job_id TEXT NOT NULL REFERENCES data_export_jobs(id) ON DELETE CASCADE,
      part INTEGER NOT NULL, contents TEXT NOT NULL, PRIMARY KEY(job_id, part)
    )`);
    await db.run('INSERT INTO schema_versions(name) VALUES (?)', [version]);
  });
}

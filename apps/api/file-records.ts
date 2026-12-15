import { randomBytes } from 'node:crypto';
import { db } from './db.js';
import { deleteObject, getObject, objectWritesEnabled, putObject, sha256 } from './object-storage.js';
import { nowIso } from './util.js';
import { outsideWorkspace, workspaceId } from './workspace-context.js';

type FileRecord = {
  id: number; workspace_id: number; name: string; mime: string; data: Uint8Array;
  object_key: string | null; object_version: string | null; content_sha256: string | null; byte_size: number | null;
};

export async function fileBytes(row: FileRecord) {
  const legacy = Buffer.from(row.data);
  if (!row.object_key) return legacy;
  try {
    return await getObject(row.object_key, row.byte_size!, row.content_sha256!, row.object_version);
  } catch (error) {
    if (legacy.length === row.byte_size && sha256(legacy) === row.content_sha256) return legacy;
    throw error;
  }
}

export async function readFileRecord(name: string) {
  const row = await db.get<FileRecord>('SELECT * FROM files WHERE name=?', [name]);
  return row && { mime: row.mime, data: await fileBytes(row) };
}

export async function storeFile(mime: string, extension: string, bytes: Buffer) {
  const workspace = workspaceId();
  const name = randomBytes(16).toString('hex') + extension;
  const digest = sha256(bytes);
  const key = objectWritesEnabled(workspace) ? `everjoy/files/${workspace}/${name}` : null;
  const version = key ? await putObject(key, mime, bytes, digest) : null;
  await db.run(`INSERT INTO files(workspace_id,name,mime,data,created_at,object_key,object_version,content_sha256,byte_size)
    VALUES (?,?,?,?,?,?,?,?,?)`, [workspace, name, mime, key ? Buffer.alloc(0) : bytes, nowIso(), key, version, digest, bytes.length]);
  return name;
}

async function enqueueDeletion(key: string, version: string | null) {
  // Leave a recovery window for files referenced by a recent database restore.
  const eligible = new Date(Date.now() + 7 * 86400_000).toISOString();
  await db.run(`INSERT INTO storage_deletions(object_key,object_version,created_at,retry_at)
    VALUES (?,?,?,?) ON CONFLICT(object_key) DO NOTHING`, [key, version, nowIso(), eligible]);
}

export async function removeFile(name: string) {
  await db.tx(async () => {
    const removed = await db.get<Pick<FileRecord,'object_key' | 'object_version'>>(
      'DELETE FROM files WHERE workspace_id=? AND name=? RETURNING object_key,object_version', [workspaceId(), name]);
    if (removed?.object_key) await enqueueDeletion(removed.object_key, removed.object_version);
  });
}

export async function processFileDeletions() {
  if (!process.env.OBJECT_STORAGE_BUCKET || process.env.OBJECT_STORAGE_CLEANUP_DISABLED === '1') return;
  const rows = await db.all<{object_key:string; object_version:string|null; attempts:number}>(
    'SELECT object_key,object_version,attempts FROM storage_deletions WHERE retry_at<=? ORDER BY retry_at LIMIT 10', [nowIso()]);
  for (const row of rows) {
    // A restored reference takes precedence over a pending deletion.
    if (await db.get('SELECT id FROM files WHERE object_key=?', [row.object_key])) continue;
    try {
      await deleteObject(row.object_key, row.object_version);
      await db.run('DELETE FROM storage_deletions WHERE object_key=?', [row.object_key]);
    } catch {
      const next = new Date(Date.now() + Math.min(3600_000, 60_000 * 2 ** row.attempts)).toISOString();
      await db.run('UPDATE storage_deletions SET attempts=attempts+1,retry_at=? WHERE object_key=?', [next, row.object_key]);
    }
  }
}

export async function backfillFileBatch(workspace: number, after: number, limit: number) {
  return outsideWorkspace(async () => {
    const pending = await db.all<{id:number}>(
      'SELECT id FROM files WHERE workspace_id=? AND id>? AND object_key IS NULL ORDER BY id LIMIT ?', [workspace, after, limit]);
    let copied = 0;
    for (const { id } of pending) {
      const row = await db.get<FileRecord>('SELECT * FROM files WHERE id=? AND workspace_id=? AND object_key IS NULL', [id, workspace]);
      if (!row) continue;
      const data = Buffer.from(row.data);
      if (!data.length) throw new Error(`Missing database bytes for file record ${id}`);
      const digest = sha256(data);
      const key = `everjoy/files/${workspace}/${row.name}`;
      const version = await putObject(key, row.mime, data, digest);
      const updated = await db.run(`UPDATE files SET object_key=?,object_version=?,content_sha256=?,byte_size=?
        WHERE id=? AND workspace_id=? AND object_key IS NULL`, [key, version, digest, data.length, id, workspace]);
      if (updated.changes) copied++;
      else if (!(await db.get('SELECT id FROM files WHERE id=?', [id]))) await enqueueDeletion(key, version);
    }
    return { copied, scanned: pending.length, after: pending.at(-1)?.id ?? after };
  });
}

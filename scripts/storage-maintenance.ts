import { lstat, readFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { db } from '../apps/api/db.js';
import { backfillFileBatch } from '../apps/api/file-records.js';
import { getObject, putObject, sha256 } from '../apps/api/object-storage.js';

import { uploadDir } from '../apps/api/files.js';
import { nowIso } from '../apps/api/util.js';

const [mode, scope, cursor = '0', page = '20'] = process.argv.slice(2);
const [workspace, after, limit] = [scope,cursor,page].map(Number);
const diskCopy = mode === 'copy-disk';
if (!['inventory','copy','verify','copy-disk'].includes(mode) || !Number.isSafeInteger(workspace) || workspace < 1
  || (!diskCopy && (![after,limit].every(Number.isSafeInteger) || after < 0 || limit < 1 || limit > 100))) {
  throw new Error('Usage: npx tsx scripts/storage-maintenance.ts inventory|copy|verify WORKSPACE [AFTER_ID] [LIMIT ≤ 100], or copy-disk WORKSPACE FILE_NAME');
}

async function copyLegacyDisk(name: string) {
  const formats: Record<string,string> = { '.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png',
    '.webp':'image/webp','.heif':'image/heif','.heic':'image/heic' };
  const mime = formats[extname(name).toLowerCase()];
  if (basename(name) !== name || !mime || !/^[A-Za-z0-9_.-]+$/.test(name)) throw new Error('Invalid legacy file name');
  const referenced = await db.get(`SELECT 1 FROM (
    SELECT workspace_id,photo AS name FROM users
    UNION ALL SELECT workspace_id,photo FROM complaints
    UNION ALL SELECT workspace_id,signature FROM order_signoffs
    UNION ALL SELECT workspace_id,value FROM workspace_settings WHERE key='upi_qr_file'
  ) refs WHERE workspace_id=? AND name IN (?,?) LIMIT 1`, [workspace,name,JSON.stringify(name)]);
  if (!referenced) throw new Error('File has no reference in this workspace');
  const existing = await db.get<{workspace_id:number}>('SELECT workspace_id FROM files WHERE name=?',[name]);
  if (existing) {
    if (existing.workspace_id !== workspace) throw new Error('File is already assigned to another workspace');
    return {copied:0};
  }
  const source = join(uploadDir,name);
  const metadata = await lstat(source);
  if (!metadata.isFile() || metadata.size > 5 * 1024 ** 2) throw new Error('Legacy file is unavailable or exceeds the upload limit');
  const data = await readFile(source);
  const digest = sha256(data), key = `everjoy/files/${workspace}/${name}`;
  const version = await putObject(key,mime,data,digest);
  const saved = await db.run(`INSERT INTO files(workspace_id,name,mime,data,created_at,object_key,object_version,content_sha256,byte_size)
    VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(name) DO NOTHING`, [workspace,name,mime,Buffer.alloc(0),nowIso(),key,version,digest,data.length]);
  return {copied:Number(saved.changes)};
}
await db.open();
try {
  if (mode === 'inventory') {
    const [files, missing] = await Promise.all([
      db.get(`SELECT COUNT(*) AS files, SUM(CASE WHEN object_key IS NOT NULL THEN 1 ELSE 0 END) AS copied,
        COALESCE(SUM(LENGTH(data)),0) AS database_bytes FROM files WHERE workspace_id=?`,[workspace]),
      db.get(`SELECT COUNT(*) AS unresolved_references FROM (
        SELECT photo AS name FROM users WHERE workspace_id=? AND photo IS NOT NULL
        UNION SELECT photo FROM complaints WHERE workspace_id=? AND photo IS NOT NULL
        UNION SELECT signature FROM order_signoffs WHERE workspace_id=? AND signature IS NOT NULL
      ) AS ref WHERE NOT EXISTS (SELECT id FROM files WHERE files.workspace_id=? AND files.name=ref.name)`,
      [workspace,workspace,workspace,workspace]),
    ]);
    console.log(JSON.stringify({workspace,...files,...missing}));
  } else if (mode === 'copy') console.log(JSON.stringify(await backfillFileBatch(workspace,after,limit)));
  else if (diskCopy) console.log(JSON.stringify(await copyLegacyDisk(cursor)));
  else {
    const rows = await db.all<{id:number;object_key:string;object_version:string|null;content_sha256:string;byte_size:number}>(
      'SELECT id,object_key,object_version,content_sha256,byte_size FROM files WHERE workspace_id=? AND id>? AND object_key IS NOT NULL ORDER BY id LIMIT ?',
      [workspace,after,limit]);
    for (const file of rows) {
      try { await getObject(file.object_key,file.byte_size,file.content_sha256,file.object_version); }
      catch { throw new Error(`Object verification failed for file record ${file.id}`); }
    }
    console.log(JSON.stringify({verified:rows.length,after:rows.at(-1)?.id ?? after}));
  }
} finally { await db.close(); }

import { open, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Request, Response } from 'express';
import { db, TABLES, logActivity, type Row } from './db.js';
import { fileBytes } from './file-records.js';
import { dayKey, HttpError, nowIso } from './util.js';
import { outsideWorkspace, scopeFilter, workspaceId } from './workspace-context.js';

const keys: Partial<Record<typeof TABLES[number], string[]>> = {
  students: ['user_id'], customers: ['user_id'], settings: ['key'], counters: ['name'],
  staff_workspaces: ['user_id','workspace_id'], workspace_settings: ['workspace_id','key'],
  workspace_counters: ['workspace_id','name'], invoice_items: ['order_id','line_no'],
  office_exceptions: ['workspace_id','source_kind','source_id'],
};
const jsonSafe = (row: Row) => Object.fromEntries(Object.entries(row)
  .map(([k, v]) => [k, v instanceof Uint8Array ? Buffer.from(v).toString('base64') : v]));
let busy = false;

export async function downloadLegacyBackup(req: Request, res: Response, actor: number) {
  if (busy) throw new HttpError(409, 'A backup is already being prepared. Try again shortly.');
  busy = true;
  let dir: string | undefined;
  let downloading = false;
  try {
    dir = await mkdtemp(join(tmpdir(), 'everjoy-backup-'));
    const full = req.query.scope !== 'selected';
    const hasObjects = full && db.isFile && await outsideWorkspace(() =>
      db.get('SELECT id FROM files WHERE object_key IS NOT NULL LIMIT 1'));
    const sqliteCopy = full && db.isFile && !hasObjects;
    const extension = sqliteCopy ? 'db' : 'json';
    const destination = join(dir, 'backup.' + extension);
    if (sqliteCopy) {
      await db.backupFile(destination);
      const { default: Sqlite } = await import('better-sqlite3');
      const copy = new Sqlite(destination);
      try { copy.exec('DELETE FROM app_secrets; DELETE FROM office_saved_views; DELETE FROM data_export_jobs; DELETE FROM data_export_chunks; VACUUM;'); }
      finally { copy.close(); }
    } else {
      const output = await open(destination, 'wx', 0o600);
      let written = 0;
      const append = async (value: string) => {
        if (res.destroyed) throw new Error('Backup download disconnected');
        written += Buffer.byteLength(value);
        if (written > 512 * 1024 ** 2) throw new HttpError(413, 'This backup exceeds the legacy download limit.');
        await output.writeFile(value);
      };
      const snapshot = () => db.tx(async () => {
        if (db.dialect === 'postgres') await db.run('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
        await append(JSON.stringify({ app:'everjoy-lawndry', version:1, exported_at:nowIso() }).slice(0, -1) + ',"tables":{');
        let separator = '';
        for (const table of TABLES) {
          if (!full && (table === 'settings' || table === 'counters')) continue;
          const columns = keys[table] ?? ['id'];
          const scope = !full && table === 'campus_clients' ? 'id IN (SELECT client_id FROM workspaces WHERE '+scopeFilter(workspaceId(),'id')+')' : !full && ['workspaces','staff_workspaces'].includes(table)
            ? scopeFilter(workspaceId(), table === 'workspaces' ? 'id' : 'workspace_id') : '1=1';
          await append(separator + JSON.stringify(table) + ':[');
          separator = ',';
          let previous: unknown[] = [];
          let comma = '';
          const limit = table === 'files' ? 1 : 250;
          const tuple = (parts: string[]) => parts.length > 1 ? '(' + parts.join(',') + ')' : parts[0];
          while (true) {
            const cursor = previous.length ? ` AND ${tuple(columns)} > ${tuple(columns.map(() => '?'))}` : '';
            const rows = await db.all<Row>(`SELECT * FROM ${table} WHERE ${scope}${cursor} ORDER BY ${columns.join(',')} LIMIT ?`, [...previous, limit]);
            const page = [];
            for (const row of rows) {
              if (table === 'files') {
                const { object_key, object_version, content_sha256, byte_size, ...legacy } = row;
                const data = await fileBytes(row as Parameters<typeof fileBytes>[0]);
                page.push(comma + JSON.stringify(jsonSafe({ ...legacy, data })));
              } else {
                // The selected-scope compatibility endpoint remains a records export.
                if (!full) for (const name of Object.keys(row)) {
                  if (/password|claim_(code|ticket|hash)|token_version|secret/.test(name)) delete row[name];
                }
                page.push(comma + JSON.stringify(jsonSafe(row)));
              }
              comma = ',';
            }
            if (page.length) await append(page.join(''));
            if (rows.length < limit) break;
            const last = rows.at(-1)!;
            previous = columns.map(column => last[column]);
          }
          await append(']');
        }
        await append('}}');
      });
      try { await (full ? outsideWorkspace(snapshot) : snapshot()); }
      finally { await output.close(); }
    }
    await logActivity(actor, 'BACKUP_DOWNLOADED', 'system', null);
    const downloadDir = dir;
    res.setHeader('Cache-Control', 'no-store');
    res.download(destination, `everjoy-laundry-backup-${dayKey()}.${extension}`,
      () => {
        busy = false;
        void rm(downloadDir, { recursive: true, force: true }).catch(() => console.warn('Legacy backup cleanup failed'));
      });
    downloading = true;
    dir = undefined;
  } finally {
    if (!downloading) busy = false;
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}

import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import type { Response } from 'express';
import { db, logActivity, type Row } from './db.js';
import { aggregateScopes, currentWorkspace, inWorkspace, outsideWorkspace, type Workspace } from './workspace-context.js';
import { HttpError, nowIso } from './util.js';

const reports = {
  orders: {
    columns: ['id','workspace_id','order_no','day_key','status','student_id','weight_kg','clothes_count','amount','gst_amount','payment_status'],
    from: 'orders o WHERE o.day_key>=? AND o.day_key<=?', id: 'o.id', date: true,
  },
  students: {
    columns: ['user_id','workspace_id','id_card_no','u.name','u.mobile','hostel_id','room_no','status','left_at'],
    from: 'students s JOIN users u ON u.id=s.user_id WHERE 1=1', id: 's.user_id', alias: 's',
  },
  customers: {
    columns: ['user_id','workspace_id','u.name','c.mobile','address','email'],
    from: 'customers c JOIN users u ON u.id=c.user_id WHERE 1=1', id: 'c.user_id', alias: 'c',
  },
  staff: {
    columns: ['id','name','mobile','role','active','created_at'],
    from: "users u WHERE u.role='STAFF'", id: 'u.id',
  },
  complaints: {
    columns: ['id','workspace_id','student_id','order_id','category','description','status','created_at'],
    from: 'complaints c WHERE 1=1', id: 'c.id',
  },
} as const;
export const exportDatasets = ['orders','students','customers','staff','complaints'] as const;
type Dataset = typeof exportDatasets[number];
type Job = {
  id:string; workspace_id:number; owner_id:number; dataset:Dataset; start_day:string; end_day:string;
  state:'QUEUED'|'RUNNING'|'READY'|'FAILED'; created_at:string; expires_at:string; attempt:string; row_count:number;
};
const batch = 250;
let running = false;
const expires = () => new Date(Date.now()+24*3600_000).toISOString();

export function csv(values: unknown[]) {
  return values.map(value => {
    if (typeof value === 'number') return String(value);
    const input = value == null ? '' : String(value);
    // Quoting cells alone does not stop spreadsheet formula evaluation.
    const cell = /^[\s\u0000-\u001f]*[=+\-@]|^[\t\r\n]/u.test(input) ? "'" + input : input;
    return '"' + cell.replaceAll('"','""') + '"';
  }).join(',')+'\r\n';
}

const present = ({id,dataset,state,created_at,expires_at,row_count}: Job) =>
  ({id,dataset,state,created_at,expires_at,row_count});

export async function queueDataExport(owner: number, dataset: Dataset, from: string, to: string) {
  return db.tx(async () => {
    await db.lockRow('users', owner);
    const now = nowIso();
    const pending = await db.get<{n:number}>(`SELECT COUNT(*) AS n FROM data_export_jobs
      WHERE owner_id=? AND expires_at>? AND state IN ('QUEUED','RUNNING')`, [owner,now]);
    if (Number(pending?.n)>=3) throw new HttpError(409,'Three exports are already queued. Try again when one finishes.');
    const id = randomUUID();
    await db.run(`INSERT INTO data_export_jobs(id,workspace_id,owner_id,dataset,start_day,end_day,state,created_at,expires_at)
      VALUES (?,?,?,?,?,?,'QUEUED',?,?)`, [id,currentWorkspace().id,owner,dataset,from,to,now,expires()]);
    await logActivity(owner,'DATA_EXPORT_REQUESTED','export',id,dataset);
    return {id};
  });
}
export async function listDataExports(owner: number) {
  return (await db.all<Job>(`SELECT * FROM data_export_jobs WHERE owner_id=? AND workspace_id=? AND expires_at>?
    ORDER BY created_at DESC,id DESC LIMIT 20`,[owner,currentWorkspace().id,nowIso()])).map(present);
}
export async function cancelDataExport(owner: number, id: string) {
  const deleted = await db.run(`DELETE FROM data_export_jobs WHERE id=? AND owner_id=? AND workspace_id=?
    AND state IN ('QUEUED','RUNNING')`,[id,owner,currentWorkspace().id]);
  if (!deleted.changes) throw new HttpError(404,'Export is no longer queued.');
  await logActivity(owner,'DATA_EXPORT_CANCELLED','export',id);
}

async function build(job: Job) {
  const owner = await db.get("SELECT id FROM users WHERE id=? AND role='ADMIN' AND active=1", [job.owner_id]);
  const workspace = aggregateScopes.find(x => x.id === job.workspace_id) ??
    await db.get<Workspace>('SELECT id,code,name,kind,status,timezone FROM workspaces WHERE id=? AND deleted_at IS NULL', [job.workspace_id]);
  if (!owner || !workspace) throw new Error('Export scope is no longer available');
  const report = reports[job.dataset];
  const columnName = (column: string) => column.split('.').at(-1)!;
  const select = report.columns.map(c => c.includes('.') || !('alias' in report) ? c : report.alias+'.'+c);
  const collect = () => db.tx(async () => {
    if (db.dialect==='postgres') await db.run('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await db.run('DELETE FROM data_export_chunks WHERE job_id=?',[job.id]);
    let after = 0, part = 0, count = 0, bytes = 0;
    await db.run('INSERT INTO data_export_chunks(job_id,part,contents) VALUES (?,?,?)',
      [job.id,part++,'\ufeff'+csv(report.columns.map(columnName))]);
    while (true) {
      const rows = await db.all<Row>(`SELECT ${select.join(',')},${report.id} AS cursor_id
        FROM ${report.from} AND ${report.id}>? ORDER BY ${report.id} LIMIT ?`,
        [...('date' in report ? [job.start_day,job.end_day] : []),after,batch]);
      if (!rows.length) break;
      const chunk = rows.map(row => csv(report.columns.map(column => row[columnName(column)]))).join('');
      bytes += Buffer.byteLength(chunk);
      if (bytes > 64 * 1024 ** 2) throw new Error('Export exceeds the download limit');
      await db.run('INSERT INTO data_export_chunks(job_id,part,contents) VALUES (?,?,?)',[job.id,part++,chunk]);
      count += rows.length;
      after = Number(rows.at(-1)!.cursor_id);
    }
    const result = await db.run(`UPDATE data_export_jobs SET state='READY',row_count=?,lease_until=NULL,expires_at=?
      WHERE id=? AND attempt=? AND state='RUNNING'`, [count,expires(),job.id,job.attempt]);
    if (!result.changes) throw new Error('Export lease ended');
  });
  await inWorkspace(workspace, collect);
}

export async function processDataExports() {
  if (running) return;
  running = true;
  try {
    await outsideWorkspace(async () => {
      const now = nowIso();
      await db.run('DELETE FROM data_export_jobs WHERE expires_at<=?', [now]);
      const lease = new Date(Date.now()+15*60_000).toISOString();
      const attempt = randomUUID();
      const job = await db.get<Job>(`UPDATE data_export_jobs SET state='RUNNING',lease_until=?,attempt=?
        WHERE id=(SELECT id FROM data_export_jobs WHERE state='QUEUED' OR (state='RUNNING' AND lease_until<=?)
          ORDER BY created_at,id LIMIT 1) AND (state='QUEUED' OR (state='RUNNING' AND lease_until<=?))
        RETURNING *`, [lease,attempt,now,now]);
      if (!job) return;
      try { await build(job); }
      catch (error) {
        console.warn('Data export did not complete', job.id, error instanceof Error ? error.name : 'Unknown error');
        await db.run("UPDATE data_export_jobs SET state='FAILED',lease_until=NULL WHERE id=? AND attempt=?", [job.id,attempt]);
      }
    });
  } finally { running = false; }
}

export async function sendDataExport(owner: number, id: string, res: Response) {
  const job = await db.get<Job>(`SELECT * FROM data_export_jobs WHERE id=? AND owner_id=? AND workspace_id=?
    AND state='READY' AND expires_at>?`,[id,owner,currentWorkspace().id,nowIso()]);
  if (!job) throw new HttpError(404,'Export is unavailable or has expired.');
  await logActivity(owner,'DATA_EXPORT_DOWNLOADED','export',id,job.dataset);
  res.type('text/csv; charset=utf-8');
  res.setHeader('Cache-Control','no-store');
  res.attachment(`everjoy-${job.dataset}-${job.created_at.slice(0,10)}.csv`);
  const chunks = async function* () {
    let part = 0;
    while (!res.destroyed) {
      const row = await db.get<{contents:string}>('SELECT contents FROM data_export_chunks WHERE job_id=? AND part=?',[id,part++]);
      if (!row) break;
      yield row.contents;
    }
  };
  await pipeline(Readable.from(chunks()), res);
}

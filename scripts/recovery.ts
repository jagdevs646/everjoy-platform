import { execFile } from 'node:child_process';
import { link, lstat, mkdtemp, mkdir, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import pg from 'pg';
import { getObject, sha256 } from '../apps/api/object-storage.js';

const run = promisify(execFile);
type Media = { id: number; object_key: string; object_version: string | null; content_sha256: string; byte_size: number };
const mediaQuery = `SELECT id, object_key, object_version, content_sha256, byte_size FROM files
  WHERE object_key IS NOT NULL AND id > $1 ORDER BY id LIMIT 100`;
const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);

async function command(name: string, args: string[], env = process.env) {
  try {
    await run(name, args, { env });
  } catch {
    // Database client errors can include paths or data. Keep operator logs free of both.
    throw new Error(`${name} failed; verify the tool version, permissions and configuration.`);
  }
}

function connection(variable: string) {
  const raw = process.env[variable];
  if (!raw) throw new Error(`Set ${variable} to a direct PostgreSQL connection URL.`);
  let url: URL;
  try { url = new URL(raw); }
  catch { throw new Error(`${variable} is not a valid PostgreSQL connection URL.`); }
  if (!['postgresql:', 'postgres:'].includes(url.protocol) || !url.hostname
    || !/^\/[a-zA-Z0-9_-]+$/.test(url.pathname) || url.hostname.includes('-pooler')) {
    throw new Error(`${variable} must be a direct PostgreSQL connection URL.`);
  }
  const local = localHosts.has(url.hostname);
  // The CLI and Node must resolve exactly the same database, transport and identity.
  url.search = '';
  url.searchParams.set('sslmode', local ? 'disable' : 'verify-full');
  const env = { ...process.env, PGOPTIONS: '', PGSERVICE: '', PGSSLMODE: local ? 'disable' : 'verify-full',
    PGHOSTADDR: '', PGHOST: url.hostname.replace(/^\[|\]$/g, ''), PGPORT: url.port || '5432',
    PGDATABASE: url.pathname.slice(1), PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password) };
  if (!url.username || !url.password) throw new Error(`${variable} needs a username and password.`);
  return { env, url, local, client: new pg.Client({ connectionString: url.href, connectionTimeoutMillis: 15000 }) };
}

async function* mediaRows(client: pg.Client) {
  let after = 0;
  for (;;) {
    const { rows } = await client.query<Media>(mediaQuery, [after]);
    for (const row of rows) yield row;
    if (rows.length < 100) return;
    after = rows.at(-1)!.id;
  }
}

async function assertResolvedMedia(client: pg.Client) {
  const result = await client.query<{ missing: boolean }>(`SELECT EXISTS (
    SELECT 1 FROM (
      SELECT workspace_id, photo AS name FROM users
      UNION ALL SELECT workspace_id, photo FROM complaints
      UNION ALL SELECT workspace_id, signature FROM order_signoffs
      UNION ALL SELECT workspace_id, value::json #>> '{}' FROM workspace_settings WHERE key='upi_qr_file'
    ) refs WHERE name IS NOT NULL AND name <> '' AND NOT EXISTS (
      SELECT 1 FROM files WHERE files.workspace_id=refs.workspace_id AND files.name=refs.name
    )
  ) AS missing`);
  if (result.rows[0].missing) throw new Error('Unresolved media references found. Import legacy files before backup.');
}

async function backup(directory: string, archive: string, certificate: string) {
  const signer = process.env.EVERJOY_BACKUP_SIGNER_CERT;
  const signingKey = process.env.EVERJOY_BACKUP_SIGNER_KEY;
  if (!signer || !signingKey) throw new Error('Set the backup signer certificate and key paths.');
  const { client, env } = connection('EVERJOY_BACKUP_DATABASE_URL');
  await client.connect();
  let files = 0;
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const { rows: [snapshot] } = await client.query<{ id: string }>('SELECT pg_export_snapshot() AS id');
    await assertResolvedMedia(client);
    await mkdir(path.join(directory, 'media'), { mode: 0o700 });
    await command('pg_dump', ['--format=custom', '--no-owner', '--no-privileges',
      '--snapshot', snapshot.id, '--file', path.join(directory, 'database.dump')], env);
    for await (const file of mediaRows(client)) {
      const bytes = await getObject(file.object_key, file.byte_size, file.content_sha256, file.object_version);
      await writeFile(path.join(directory, 'media', String(file.id)), bytes, { mode: 0o600, flag: 'wx' });
      files++;
    }
    await client.query('COMMIT');
  } finally {
    await client.end();
  }

  const tar = path.join(directory, 'recovery.tar');
  const signed = path.join(directory, 'recovery.signed');
  await command('tar', ['-cf', tar, '-C', directory, 'database.dump', 'media']);
  await command('openssl', ['cms', '-sign', '-binary', '-stream', '-nodetach', '-in', tar, '-signer',
    signer, '-inkey', signingKey, '-outform', 'DER', '-out', signed]);
  // Publish only complete archives. The hard link fails if an earlier backup has the same name.
  const publishDir = await mkdtemp(path.join(path.dirname(path.resolve(archive)), '.everjoy-backup-'));
  try {
    const staged = path.join(publishDir, 'backup.cms');
    const output = await open(staged, 'wx', 0o600);
    await output.close();
    await command('openssl', ['cms', '-encrypt', '-binary', '-aes-256-gcm', '-stream', '-in', signed,
      '-outform', 'DER', '-out', staged, certificate]);
    await link(staged, archive);
  } finally {
    await rm(publishDir, { recursive: true, force: true });
  }
  return files;
}

async function restore(directory: string, archive: string, certificate: string, key: string) {
  const { client, env, url, local } = connection('EVERJOY_RESTORE_DATABASE_URL');
  if (!local || !/^\/everjoy_restore_[a-z0-9_]+$/.test(url.pathname)) {
    throw new Error('Restore requires a fresh local database named everjoy_restore_….');
  }
  const signer = process.env.EVERJOY_BACKUP_SIGNER_CERT;
  if (!signer) throw new Error('Set the trusted backup signer certificate path.');
  // Authenticate the archive and verify its signer before connecting to the target.
  const signed = path.join(directory, 'recovery.signed');
  const tar = path.join(directory, 'recovery.tar');
  await command('openssl', ['cms', '-decrypt', '-binary', '-inform', 'DER', '-in', archive,
    '-recip', certificate, '-inkey', key, '-out', signed]);
  await command('openssl', ['cms', '-verify', '-binary', '-inform', 'DER', '-in', signed,
    '-nointern', '-certfile', signer, '-noverify', '-out', tar]);
  const { stdout } = await run('tar', ['-tf', tar], { maxBuffer: 16 * 1024 * 1024 });
  if (stdout.trimEnd().split('\n').some(name => !/^(database\.dump|media\/\d*)$/.test(name))) {
    throw new Error('The decrypted archive contains unexpected paths.');
  }
  await command('tar', ['-xf', tar, '--no-same-owner', '--no-same-permissions', '-C', directory]);

  await client.connect();
  try {
    const { rows: [target] } = await client.query<{ occupied: boolean }>(`SELECT EXISTS (
      SELECT 1 FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
    ) AS occupied`);
    if (target.occupied) throw new Error('Restore target is not empty.');
    await command('pg_restore', ['--single-transaction', '--no-owner', '--no-privileges',
      '--dbname', env.PGDATABASE, path.join(directory, 'database.dump')], env);
    await client.query('BEGIN');
    let files = 0;
    for await (const file of mediaRows(client)) {
      const mediaPath = path.join(directory, 'media', String(file.id));
      const stat = await lstat(mediaPath);
      if (!stat.isFile() || stat.size !== file.byte_size) throw new Error('Recovery media is missing or has an unexpected size.');
      const bytes = await readFile(mediaPath);
      if (sha256(bytes) !== file.content_sha256) throw new Error('Recovery media checksum mismatch.');
      await client.query(`UPDATE files SET data=$1, object_key=NULL, object_version=NULL WHERE id=$2`, [bytes, file.id]);
      files++;
    }
    // The recovered media are now database-backed. Old object deletion jobs belong to the original environment.
    await client.query('DELETE FROM storage_deletions');
    await assertResolvedMedia(client);
    const { rows: [integrity] } = await client.query<{ invalid: boolean }>(`SELECT EXISTS (
      SELECT 1 FROM files WHERE content_sha256 IS NOT NULL
        AND (octet_length(data) IS DISTINCT FROM byte_size OR encode(sha256(data),'hex') <> content_sha256)
    ) AS invalid`);
    if (integrity.invalid) throw new Error('The restored database contains an invalid file checksum.');
    await client.query('COMMIT');
    return files;
  } finally {
    await client.end();
  }
}

const [operation, archive, certificate, key, ...extra] = process.argv.slice(2);
if (!archive || !certificate || extra.length || (operation === 'backup' && key)
  || (operation !== 'backup' && (operation !== 'restore' || !key))) {
  throw new Error('Usage: recovery.ts backup ARCHIVE RECIPIENT_CERT, or recovery.ts restore ARCHIVE RECIPIENT_CERT PRIVATE_KEY.');
}
const directory = await mkdtemp(path.join(tmpdir(), 'everjoy-recovery-'));
try {
  const files = operation === 'backup'
    ? await backup(directory, archive, certificate)
    : await restore(directory, archive, certificate, key);
  console.log(JSON.stringify({ operation, verifiedMedia: files }));
} finally {
  await rm(directory, { recursive: true, force: true });
}

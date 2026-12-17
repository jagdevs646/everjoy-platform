import { signInAdmin } from './sign-in.js';
import { createServer } from 'node:http';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createApp } from '../apps/api/app.js';
import { db, insertId } from '../apps/api/db.js';
import { processDataExports } from '../apps/api/data-exports.js';
import { backfillFileBatch, processFileDeletions, readFileRecord, removeFile, storeFile } from '../apps/api/file-records.js';
import { dayKey, nowIso } from '../apps/api/util.js';

const objects = new Map<string, Buffer>();
const endpoint = createServer(async (req,res) => {
  const key = new URL(req.url!, 'http://localhost').pathname;
  res.setHeader('x-amz-version-id', 'version-1');
  if (req.method === 'PUT') {
    if (objects.has(key)) { res.writeHead(412).end(); return; }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    objects.set(key,Buffer.concat(chunks));
    res.writeHead(200).end();
  } else if (req.method === 'DELETE') {
    objects.delete(key);
    res.writeHead(204).end();
  } else {
    const bytes = objects.get(key);
    if (bytes) res.writeHead(200, {'content-length':bytes.length}).end(bytes);
    else res.writeHead(404).end();
  }
}).listen(0,'127.0.0.1');
const address = endpoint.address() ?? await new Promise<ReturnType<typeof endpoint.address>>(resolve =>
  endpoint.once('listening',()=>resolve(endpoint.address())));
Object.assign(process.env,{
  OBJECT_STORAGE_BUCKET:'private', OBJECT_STORAGE_REGION:'us-east-1', OBJECT_STORAGE_PATH_STYLE:'1',
  OBJECT_STORAGE_ENDPOINT:`http://127.0.0.1:${typeof address === 'object' && address?.port}`,
  OBJECT_STORAGE_ACCESS_KEY:'test-key', OBJECT_STORAGE_SECRET_KEY:'test-secret',
});
const app = (await createApp()).listen(0,'127.0.0.1');
await new Promise<void>(resolve=>app.once('listening',resolve));
const admin = request.agent(app);
const created = nowIso();

beforeAll(async () => {
  await signInAdmin(admin);
  await admin.post('/api/auth/password').set('x-ej','1').send({current:process.env.ADMIN_PASSWORD!,next:'storage-fixture-password'}).expect(200);
});

afterAll(async () => {
  delete process.env.OBJECT_STORAGE_WRITE_WORKSPACES;
  await Promise.all([app,endpoint].map(server=>new Promise<void>(resolve=>server.close(()=>resolve()))));
  await db.close();
});

it('copies legacy bytes, falls back on a damaged object, embeds media in backup and queues deletion', async () => {
  const original = Buffer.from('synthetic image bytes');
  const legacy = await storeFile('image/png','.png',original);
  expect(await backfillFileBatch(1,0,20)).toMatchObject({copied:1,scanned:1});
  expect(await backfillFileBatch(1,0,20)).toMatchObject({copied:0,scanned:0});
  const originalKey = '/private/everjoy/files/1/'+legacy;
  expect(objects.get(originalKey)).toEqual(original);
  objects.set(originalKey,Buffer.from('damaged'));
  expect((await readFileRecord(legacy))?.data).toEqual(original);

  process.env.OBJECT_STORAGE_WRITE_WORKSPACES = '1';
  const name = await storeFile('image/png','.png',original);
  const objectKey = '/private/everjoy/files/1/'+name;
  expect((await readFileRecord(name))?.data).toEqual(original);
  const stored = await db.get<{data:Uint8Array}>('SELECT data FROM files WHERE name=?',[name]);
  expect(stored?.data.length).toBe(0);
  const backup = await admin.get('/api/admin/backup').expect(200);
  expect(backup.body.tables.files).toEqual(expect.arrayContaining([
    expect.objectContaining({name,data:original.toString('base64')}),
    expect.objectContaining({name:legacy,data:original.toString('base64')}),
  ]));
  await removeFile(name);
  expect(await readFileRecord(name)).toBeUndefined();
  expect(objects.has(objectKey)).toBe(true);
  await db.run('UPDATE storage_deletions SET retry_at=?',['2000-01-01T00:00:00.000Z']);
  await processFileDeletions();
  expect(objects.has(objectKey)).toBe(false);
  expect(await db.all('SELECT * FROM storage_deletions')).toEqual([]);
});

it('builds a durable workspace CSV with safe cells and protects the download scope', async () => {
  const hostel = await insertId("INSERT INTO hostels(name,workspace_id) VALUES ('Fixture hall',1)",[]);
  const user = await insertId(`INSERT INTO users(role,login_id,name,password_hash,created_at,workspace_id)
    VALUES ('STUDENT','STORAGE1','=1+1','password-hash-fixture',?,1)`,[created]);
  await db.run("INSERT INTO students(user_id,id_card_no,hostel_id,room_no,status,workspace_id) VALUES (?,'STORAGE1',?,'01','ACTIVE',1)",[user,hostel]);
  const {body} = await admin.post('/api/admin/data-exports').set('x-ej','1').set('x-ej-workspace','1')
    .send({dataset:'students'}).expect(202);
  await admin.get(`/api/admin/data-exports/${body.id}/download`).set('x-ej-workspace','1').expect(404);
  await processDataExports();
  const list = await admin.get('/api/admin/data-exports').set('x-ej-workspace','1').expect(200);
  expect(list.body.jobs[0]).toMatchObject({id:body.id,state:'READY',row_count:1});
  const download = await admin.get(`/api/admin/data-exports/${body.id}/download`).set('x-ej-workspace','1').expect(200);
  expect(download.text).toContain('"STORAGE1","\'=1+1"');
  expect(download.text).not.toContain('password-hash-fixture');
  await admin.get(`/api/admin/data-exports/${body.id}/download`).set('x-ej-workspace','2').expect(404);
  await request(app).get(`/api/admin/data-exports/${body.id}/download`).expect(401);

  const cancelled = await admin.post('/api/admin/data-exports').set('x-ej','1').set('x-ej-workspace','-1')
    .send({dataset:'orders',from:dayKey(),to:dayKey()}).expect(202);
  await admin.delete(`/api/admin/data-exports/${cancelled.body.id}`).set('x-ej','1').set('x-ej-workspace','-1').expect(204);
  expect((await admin.get('/api/admin/data-exports').set('x-ej-workspace','-1').expect(200)).body.jobs).toEqual([]);
});

it('preserves student usage and deterministic sorting on a paged student roster', async () => {
  const hostel = await insertId("INSERT INTO hostels(name,workspace_id) VALUES ('Paged hall',1)", []);
  const adminId = (await db.get<{ id: number }>("SELECT id FROM users WHERE login_id='ADMIN'"))!.id;
  const day = dayKey();
  for (const name of ['PAGE1', 'PAGE2']) {
    const id = await insertId(`INSERT INTO users(role,login_id,name,password_hash,created_at,workspace_id)
      VALUES ('STUDENT',?,?, 'disabled-synthetic',?,1)`, [name,name,created]);
    await db.run("INSERT INTO students(user_id,id_card_no,hostel_id,room_no,status,workspace_id) VALUES (?,?,?,'01','ACTIVE',1)",
      [id,name,hostel]);
    if (name === 'PAGE2') continue;
    for (const [suffix, status, month, weight] of [
      ['this', 'DELIVERED', day.slice(0,7), 2],
      ['open', 'WASHING', day.slice(0,7), 3],
      ['cancelled', 'CANCELLED', day.slice(0,7), 9],
      ['previous', 'RECEIVED', '2000-01', 6],
    ]) {
      await db.run(`INSERT INTO orders(order_no,student_id,hostel_name,room_no,weight_kg,clothes_count,status,qr_token,
        received_by,received_at,day_key,month_key,expected_at,updated_at,workspace_id)
        VALUES (?,?,'Paged hall','01',?,1,?,?,?, ?,?,?,?, ?,1)`,
      [`PAGE-${suffix}`,id,weight,status,`PAGE-QR-${suffix}`,adminId,created,day,month,created,created]);
    }
  }
  const page = (offset: number) => admin.get('/api/ops/students').set('x-ej', '1')
    .set('x-ej-workspace', '1').query({ hostelId: hostel, offset, limit: 1 }).expect(200);
  const first = await page(0), second = await page(1);
  expect(first.body.total).toBe(2);
  expect(first.body.rows).toHaveLength(1);
  expect(first.body.rows[0]).toMatchObject({ id_card_no: 'PAGE2', month_orders: 0, month_kg: 0, open_orders: 0 });
  expect(second.body.rows).toHaveLength(1);
  expect(second.body.rows[0]).toMatchObject({ id_card_no: 'PAGE1', month_orders: 2, month_kg: 5, open_orders: 2 });
});

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import pg from 'pg';
import request from 'supertest';
import { employeeTotp } from '../apps/api/employee-login.js';
import { createApp } from '../apps/api/app.js';
import { db, insertId } from '../apps/api/db.js';
import { processDataExports } from '../apps/api/data-exports.js';
import { dayKey, nowIso } from '../apps/api/util.js';

const testUrl = process.env.EVERJOY_BENCHMARK_DATABASE_URL;
if (testUrl) {
  let url: URL;
  try { url = new URL(testUrl); }
  catch { throw new Error('Expected a benchmark PostgreSQL URL.'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)
    || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    || !/^\/everjoy_benchmark_[a-z0-9_]+$/.test(url.pathname) || url.search) {
    throw new Error('Benchmark target must be a fresh local PostgreSQL database named everjoy_benchmark_….');
  }
  const check = new pg.Client({ connectionString: url.href });
  await check.connect();
  try {
    const { rows: [database] } = await check.query<{ occupied: boolean }>(`SELECT EXISTS (
      SELECT 1 FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
    ) AS occupied`);
    if (database.occupied) throw new Error('Benchmark database must be empty.');
  } finally {
    await check.end();
  }
}
process.env.DATABASE_URL = testUrl || 'pglite:';
process.env.NODE_ENV = 'test';
const password = crypto.randomBytes(24).toString('base64url');
const concurrency = Number(process.env.EVERJOY_BENCHMARK_CONCURRENCY ?? 1);
if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 20)
  throw Error('Choose 1 to 20 concurrent requests for this local benchmark.');
process.env.ADMIN_EMAIL = 'benchmark@everjoy.test';
process.env.ADMIN_PASSWORD = password;
process.env.DEMO_PASSWORD = password;
const app = await createApp({ demo: true });
try {
  const admin = request.agent(app);
  const start = await admin.post('/api/auth/employee/login').set('x-ej', '1')
    .send({ portal:'admin', login:process.env.ADMIN_EMAIL, password }).expect(200);
  await admin.post('/api/auth/employee/verify').set('x-ej', '1')
    .send({ challenge:start.body.challenge, code:employeeTotp(start.body.setup.secret) }).expect(200);
  await admin.post('/api/auth/password').set('x-ej', '1')
    .send({ current: password, next: 'SyntheticBenchmarkOnly!2026' }).expect(200);
  const hostel = await insertId("INSERT INTO hostels(name,workspace_id) VALUES ('Benchmark hall',1)", []);
  const created = nowIso();
  const day = dayKey();
  const staff = (await db.get<{ id: number }>("SELECT id FROM users WHERE login_id='STAFF1'"))!.id;

  async function p95(get: (iteration: number) => PromiseLike<unknown>) {
    await get(0);
    const samples: number[] = [];
    let next = 0;
    await Promise.all(Array.from({length:concurrency}, async () => {
      while (next < Math.max(20, concurrency*4)) {
        const i = next++;
        const start = performance.now();
        await get(i);
        samples.push(performance.now() - start);
      }
    }));
    const rank = Math.ceil(samples.length * .95) - 1;
    return Math.round(samples.sort((a,b) => a-b)[rank] * 10) / 10;
  }

  let previous = 0;
  for (const students of [3000, 10000, 30000]) {
    await db.run(`WITH inserted AS (
      INSERT INTO users(role,login_id,name,password_hash,created_at,workspace_id)
      SELECT 'STUDENT','RECOVERY-SCALE-'||n,'Synthetic student '||n,'disabled-synthetic',?,1
      FROM generate_series(?::int,?::int) n RETURNING id,login_id
    )
    INSERT INTO students(user_id,id_card_no,hostel_id,room_no,status,workspace_id)
    SELECT id,login_id,?,'101','ACTIVE',1 FROM inserted`, [created, previous + 1, students, hostel]);
    await db.run(`INSERT INTO orders(order_no, student_id, hostel_name, room_no, weight_kg, clothes_count,
      status, qr_token, received_by, received_at, day_key, month_key, expected_at, updated_at, workspace_id)
      SELECT s.id_card_no, s.user_id, 'Benchmark hall', '101', 4, 12, 'DELIVERED', s.id_card_no, ?, ?, ?, ?, ?, ?, 1
      FROM students s WHERE s.hostel_id=? AND NOT EXISTS (
        SELECT 1 FROM orders o WHERE o.order_no=s.id_card_no
      )`, [staff, created, day, day.slice(0,7), created, created, hostel]);
    previous = students;
    await db.run("ANALYZE");
    console.error(`Measuring ${students} synthetic students and orders.`);

    const studentDeepPageP95ms = await p95(() => admin.get('/api/ops/students').set('x-ej', '1')
      .query({ offset: students - 100, limit: 100, hostelId: hostel }).expect(200));
    console.error(`Student page p95 ${studentDeepPageP95ms} ms.`);
    const studentLookupP95ms = await p95(i => admin.get('/api/ops/students/lookup').set('x-ej', '1')
      .query({ code: `RECOVERY-SCALE-${students-i}` }).expect(200));
    console.error(`Student lookup p95 ${studentLookupP95ms} ms.`);
    const registerDeepPageP95ms = await p95(() => admin.get('/api/ops/orders').set('x-ej', '1')
      .query({ from: day, to: day, offset: students - 100, limit: 100 }).expect(200));
    console.error(`Order register p95 ${registerDeepPageP95ms} ms.`);
    const staffReportP95ms = await p95(() => admin.get(`/api/admin/staff/${staff}/report`).set('x-ej', '1')
      .query({ from: day, to: day }).expect(200));

    const started = performance.now();
    const { body: job } = await admin.post('/api/admin/data-exports').set('x-ej', '1')
      .send({ dataset: 'students' }).expect(202);
    await processDataExports();
    const { text } = await admin.get(`/api/admin/data-exports/${job.id}/download`).expect(200);
    assert.equal((text.match(/"RECOVERY-SCALE-\d+"/g) ?? []).length, students);
    console.log(JSON.stringify({ concurrency, students, orders: students, studentDeepPageP95ms,
      studentLookupP95ms, registerDeepPageP95ms, staffReportP95ms,
      exportMs: Math.round(performance.now() - started), exportBytes: Buffer.byteLength(text) }));
  }
} finally {
  await db.close();
}

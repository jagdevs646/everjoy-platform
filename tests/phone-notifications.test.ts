import request from 'supertest';
import { afterAll, expect, it, vi } from 'vitest';
import { createApp } from '../apps/api/app.js';
import { db, notify } from '../apps/api/db.js';
import { correctLaundrySpelling } from '../apps/api/laundry-spelling.js';
import { processPushQueue } from '../apps/api/push.js';

const { sendNotification } = vi.hoisted(() => ({ sendNotification: vi.fn() }));
vi.mock('web-push', () => ({ sendNotification }));

const app = await createApp({demo:true});
const login = async () => {
  const student = request.agent(app);
  const response = await student.post('/api/auth/login').set('x-ej','1').set('x-ej-workspace','1')
    .send({loginId:'EJ2026001',password:process.env.DEMO_PASSWORD!}).expect(200);
  return { student, id:response.body.user.id as number };
};
afterAll(async () => { await db.close(); });

it('queues a new notification for the signed-in destination and removes it on sign-out', async () => {
  const {student,id} = await login();
  const subscription = { provider:'web',address:'https://fcm.googleapis.com/fcm/send/test',auth:'A'.repeat(22),p256dh:'B'.repeat(87) };
  Object.assign(process.env,{PUSH_VAPID_PUBLIC_KEY:'test-public',PUSH_VAPID_PRIVATE_KEY:'test-private',PUSH_VAPID_SUBJECT:'https://everjoy.invalid'});
  try {
    await student.put('/api/me/push').set('x-ej','1').send({...subscription,address:'https://fcm.googleapis.com@localhost:3000/private'}).expect(400);
    await student.put('/api/me/push').set('x-ej','1').send(subscription).expect(204);
    expect((await student.get('/api/me/push').expect(200)).body.enabled).toBe(true);
    await notify(id,'Ready','Ready for pickup');
    expect(await db.all('SELECT notification_id FROM push_queue')).toHaveLength(1);
    await student.post('/api/auth/logout').set('x-ej','1').expect(204);
    expect(await db.all('SELECT id FROM push_devices')).toEqual([]);
    expect(await db.all('SELECT notification_id FROM push_queue')).toEqual([]);
  } finally {
    for(const key of ['PUSH_VAPID_PUBLIC_KEY','PUSH_VAPID_PRIVATE_KEY','PUSH_VAPID_SUBJECT']) delete process.env[key];
  }
});

it('delivers a queued notification without private details and removes expired subscriptions', async () => {
  const {student,id} = await login();
  const subscription = { provider:'web',address:'https://fcm.googleapis.com/fcm/send/delivery',auth:'A'.repeat(22),p256dh:'B'.repeat(87) };
  vi.stubEnv('PUSH_VAPID_PUBLIC_KEY', 'test-public');
  vi.stubEnv('PUSH_VAPID_PRIVATE_KEY', 'test-private');
  vi.stubEnv('PUSH_VAPID_SUBJECT', 'https://everjoy.invalid');
  sendNotification.mockResolvedValueOnce({ statusCode: 201 });
  sendNotification.mockRejectedValueOnce({ statusCode: 410 });
  try {
    await student.put('/api/me/push').set('x-ej','1').send(subscription).expect(204);
    await notify(id,'Ready','Private order details');
    await processPushQueue();
    expect(sendNotification).toHaveBeenCalledOnce();
    const [destination,payload] = sendNotification.mock.calls[0];
    expect(destination.endpoint).toBe(subscription.address);
    expect(JSON.parse(payload)).toEqual({ id: expect.stringMatching(/^laundry-/), title:'Everjoy Laundry', body:'You have a new laundry update.' });
    expect(await db.all('SELECT notification_id FROM push_queue')).toEqual([]);
    await notify(id,'Collected','Private order details');
    await processPushQueue();
    expect((await student.get('/api/me/push').expect(200)).body.enabled).toBe(false);
    expect(await db.all('SELECT notification_id FROM push_queue')).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
    sendNotification.mockReset();
  }
});

it('corrects saved service display names without changing an order or service ID', async () => {
  const row = await db.get<{id:number}>("SELECT id FROM services WHERE name='Wash & fold' AND workspace_id=1");
  await db.run("UPDATE services SET name='Student Lawndry Service' WHERE id=?",[row!.id]);
  await db.run("DELETE FROM schema_versions WHERE name='laundry-display-name-v1'");
  await correctLaundrySpelling();
  expect(await db.get('SELECT id,name FROM services WHERE id=?',[row!.id]))
    .toEqual({id:row!.id,name:'Student Laundry Service'});
});

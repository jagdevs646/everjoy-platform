import { Router } from 'express';
import { z } from 'zod';
import { db } from './db.js';
import { requireRole, type AuthedRequest } from './auth.js';
import { handle, HttpError, nowIso, parse } from './util.js';
import { pushOptions, sendPush, type Provider } from './push-transport.js';

export async function migratePush() {
  await migrateDevices();
  const version = 'push-dead-letters-v1';
  if (await db.get('SELECT name FROM schema_versions WHERE name=?',[version])) return;
  await db.tx(async () => {
    if (db.dialect === 'postgres') await db.run('LOCK TABLE schema_versions IN EXCLUSIVE MODE');
    if (await db.get('SELECT name FROM schema_versions WHERE name=?',[version])) return;
    await db.run(`CREATE TABLE push_dead_letters (
      device_id INTEGER NOT NULL REFERENCES push_devices(id) ON DELETE CASCADE,
      notification_id INTEGER NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
      failed_at TEXT NOT NULL, attempts INTEGER NOT NULL, PRIMARY KEY(device_id,notification_id)
    )`);
    await db.run('CREATE INDEX idx_push_dead_letters_age ON push_dead_letters(failed_at)');
    await db.run('INSERT INTO schema_versions(name) VALUES (?)',[version]);
  });
}

async function migrateDevices() {
  const version = 'device-notifications-v1';
  if (await db.get('SELECT name FROM schema_versions WHERE name=?',[version])) return;
  await db.tx(async () => {
    if (db.dialect === 'postgres') await db.run('LOCK TABLE schema_versions IN EXCLUSIVE MODE');
    if (await db.get('SELECT name FROM schema_versions WHERE name=?',[version])) return;
    await db.run(`CREATE TABLE push_devices (
      id ${db.types.id}, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      provider TEXT NOT NULL, address TEXT NOT NULL, auth TEXT, p256dh TEXT, session_key TEXT NOT NULL,
      expires_at TEXT NOT NULL, token_version INTEGER NOT NULL, UNIQUE(provider,address)
    )`);
    await db.run('CREATE INDEX idx_push_devices_user ON push_devices(user_id)');
    await db.run(`CREATE TABLE push_queue (
      device_id INTEGER NOT NULL REFERENCES push_devices(id) ON DELETE CASCADE,
      notification_id INTEGER NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
      next_at TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(device_id,notification_id)
    )`);
    await db.run('CREATE INDEX idx_push_queue_due ON push_queue(next_at)');
    await db.run('INSERT INTO schema_versions(name) VALUES (?)',[version]);
  });
}

export async function queuePush(userId: number, notification: number) {
  await db.run(`INSERT INTO push_queue(device_id,notification_id,next_at)
    SELECT id,?,? FROM push_devices WHERE user_id=? AND expires_at>?`, [notification,nowIso(),userId,nowIso()]);
}

const safeWebEndpoint = z.url({protocol:/^https$/}).max(1500).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && !url.port && !url.hash &&
    (['fcm.googleapis.com','updates.push.services.mozilla.com','web.push.apple.com'].includes(url.hostname) ||
      url.hostname.endsWith('.push.apple.com') || url.hostname.endsWith('.notify.windows.com'));
}, 'Unsupported browser push service.');
const registration = z.discriminatedUnion('provider',[
  z.object({ provider:z.literal('web'), address:safeWebEndpoint,
    auth:z.string().regex(/^[A-Za-z0-9_-]{22}$/), p256dh:z.string().regex(/^[A-Za-z0-9_-]{87}$/) }),
  z.object({ provider:z.literal('android'), address:z.string().regex(/^[A-Za-z0-9:_-]{20,350}$/) }),
  z.object({ provider:z.literal('ios'), address:z.string().regex(/^[0-9a-fA-F]{64,256}$/) }),
]);
export const pushRouter = Router();
pushRouter.use('/me/push',requireRole('STUDENT'));
pushRouter.get('/me/push',handle(async (req,res) => {
  const user = (req as AuthedRequest);
  const enabled = await db.get('SELECT id FROM push_devices WHERE user_id=? AND session_key=? AND expires_at>?',[user.user.id,user.sessionKey,nowIso()]);
  res.json({ ...pushOptions(), enabled: !!enabled });
}));
pushRouter.put('/me/push',handle(async (req,res) => {
  const user = req as AuthedRequest;
  const data = parse(registration,req.body);
  if (!pushOptions()[data.provider] || !user.sessionKey || !user.sessionExpiry) throw new HttpError(503,'Phone notifications are unavailable.');
  const id = user.user.id;
  await db.tx(async () => {
    const count = await db.get<{c:number}>('SELECT COUNT(*) AS c FROM push_devices WHERE user_id=? AND session_key=?',[id,user.sessionKey]);
    // One active destination per signed-in device session. Re-registration replaces a rotated token.
    if (count?.c) await db.run('DELETE FROM push_devices WHERE user_id=? AND session_key=? AND (provider!=? OR address!=?)',[id,user.sessionKey,data.provider,data.address]);
    const existing = await db.get<{id:number;session_key:string}>('SELECT id,session_key FROM push_devices WHERE provider=? AND address=?',[data.provider,data.address]);
    if (existing && existing.session_key !== user.sessionKey) await db.run('DELETE FROM push_devices WHERE id=?',[existing.id]);
    await db.run(`INSERT INTO push_devices(user_id,provider,address,auth,p256dh,session_key,expires_at,token_version)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(provider,address) DO UPDATE SET
      user_id=excluded.user_id,auth=excluded.auth,p256dh=excluded.p256dh,session_key=excluded.session_key,
      expires_at=excluded.expires_at,token_version=excluded.token_version`,
      [id,data.provider,data.address,'auth' in data?data.auth:null,'p256dh' in data?data.p256dh:null,user.sessionKey,user.sessionExpiry,user.sessionVersion]);
  });
  res.status(204).end();
}));
export async function removePushSession(req: AuthedRequest) {
  if (req.user && req.sessionKey) await db.run('DELETE FROM push_devices WHERE user_id=? AND session_key=?',[req.user.id,req.sessionKey]);
}
pushRouter.delete('/me/push',handle(async (req,res) => { await removePushSession(req as AuthedRequest); res.status(204).end(); }));

type Delivery = { device_id:number; notification_id:number; attempts:number; provider:Provider; address:string; auth:string|null; p256dh:string|null };
let working = false;
export async function processPushQueue() {
  if (working || !Object.values(pushOptions()).some(Boolean)) return;
  working = true;
  try {
    const now = nowIso(), cutoff = new Date(Date.now()-3600_000).toISOString();
    await db.run('DELETE FROM push_dead_letters WHERE failed_at<?',[new Date(Date.now()-7*86400_000).toISOString()]);
    await db.run('DELETE FROM push_devices WHERE expires_at<=? OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id=push_devices.user_id AND u.active=1 AND u.token_version=push_devices.token_version)',[now]);
    await db.run('DELETE FROM push_queue WHERE notification_id IN (SELECT id FROM notifications WHERE created_at<? OR read_at IS NOT NULL)',[cutoff]);
    const rows = await db.all<Delivery>(`SELECT q.device_id,q.notification_id,q.attempts,d.provider,d.address,d.auth,d.p256dh
      FROM push_queue q JOIN push_devices d ON d.id=q.device_id JOIN notifications n ON n.id=q.notification_id AND n.user_id=d.user_id WHERE q.next_at<=? ORDER BY q.next_at LIMIT 8`,[now]);
    for (const row of rows) {
      const ids = [row.device_id,row.notification_id];
      const lease = new Date(Date.now()+60_000).toISOString();
      const claim = await db.run('UPDATE push_queue SET next_at=?,attempts=attempts+1 WHERE device_id=? AND notification_id=? AND next_at<=? AND attempts=?',[lease,...ids,now,row.attempts]);
      if (!claim.changes) continue;
      try {
        if (!pushOptions()[row.provider]) throw new Error('Push provider unavailable');
        const result = await sendPush(row.provider,row.address,row.auth,row.p256dh,'laundry-'+row.notification_id);
        if (result === 'expired') await db.run('DELETE FROM push_devices WHERE id=?',[row.device_id]);
        else await db.run('DELETE FROM push_queue WHERE device_id=? AND notification_id=?',ids);
      } catch {
        const attempts = row.attempts + 1;
        if (attempts < 4) {
          const next = new Date(Date.now() + 30_000 * 2 ** row.attempts).toISOString();
          await db.run('UPDATE push_queue SET next_at=? WHERE device_id=? AND notification_id=? AND attempts=?',
            [next,...ids,attempts]);
        } else {
          // Move the failed job atomically. Never store tokens, message text or provider errors here.
          await db.tx(async () => {
            const removed = await db.run('DELETE FROM push_queue WHERE device_id=? AND notification_id=? AND attempts=?',
              [...ids,attempts]);
            if (removed.changes) await db.run(`INSERT INTO push_dead_letters(device_id,notification_id,failed_at,attempts)
              VALUES (?,?,?,?) ON CONFLICT(device_id,notification_id) DO UPDATE SET failed_at=excluded.failed_at,attempts=excluded.attempts`,
              [...ids,nowIso(),attempts]);
          });
          console.warn('Push delivery moved to dead letters');
        }
      }
    }
  } finally { working = false; }
}

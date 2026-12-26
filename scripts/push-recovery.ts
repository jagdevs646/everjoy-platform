// Operator tool. A retry only queues the original job, with its original device and notification.
import { db } from '../apps/api/db.js';
import { nowIso } from '../apps/api/util.js';

if (!process.env.DATABASE_URL && !process.env.DB_PATH) throw Error('Select the intended database explicitly.');
const [action='list', device, notice] = process.argv.slice(2);
const ids = [Number(device),Number(notice)];
if (action !== 'list' && !(action === 'retry' && ids.every(n=>Number.isSafeInteger(n) && n>0)))
  throw Error('Use list or retry DEVICE_ID NOTIFICATION_ID.');

await db.open();
try {
  if (action === 'list') {
    console.table(await db.all(`SELECT device_id,notification_id,attempts,failed_at
      FROM push_dead_letters ORDER BY failed_at DESC LIMIT 100`));
  } else {
    const now = nowIso(), cutoff = new Date(Date.now()-3600_000).toISOString();
    await db.tx(async ()=>{
      const queued = await db.run(`INSERT INTO push_queue(device_id,notification_id,next_at)
        SELECT f.device_id,f.notification_id,? FROM push_dead_letters f
        JOIN push_devices d ON d.id=f.device_id
        JOIN users u ON u.id=d.user_id AND u.active=1 AND u.token_version=d.token_version
        JOIN notifications n ON n.id=f.notification_id AND n.user_id=d.user_id
        WHERE f.device_id=? AND f.notification_id=? AND d.expires_at>? AND n.read_at IS NULL AND n.created_at>=?
        ON CONFLICT(device_id,notification_id) DO NOTHING`,[now,...ids,now,cutoff]);
      if (!queued.changes) throw Error('Job is missing, already queued, read or expired.');
      await db.run('DELETE FROM push_dead_letters WHERE device_id=? AND notification_id=?',ids);
    });
    console.log('Queued one push notification.');
  }
} finally { await db.close(); }

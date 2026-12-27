import pg from 'pg';
import { createApp } from '../server/dist/apps/api/app.js';

async function bootstrap() {
  const connectionString = process.env.DATABASE_URL;
  if (process.env.EVERJOY_OWNER !== '1' || !connectionString?.startsWith('postgres')) {
    throw new Error('Owner database configuration required.');
  }
  // A fresh deployment can receive several simultaneous cold starts. Serialize
  // migrations on a direct Neon session, then release the lock by closing it.
  const lock = new pg.Client({connectionString, connectionTimeoutMillis: 15000});
  await lock.connect();
  try {
    await lock.query("SELECT pg_advisory_lock(hashtext('everjoy-owner-setup'))");
    return await createApp();
  } finally {
    await lock.end();
  }
}

let app;
export default async function handler(req, res) {
  app ??= bootstrap().catch(error => {
    app = undefined;
    throw error;
  });
  const serve = await app;
  return serve(req, res);
}

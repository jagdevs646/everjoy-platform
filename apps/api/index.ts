import {startReporting} from './network-reporter.js';
import { processPushQueue } from './push.js';
import { processDataExports } from './data-exports.js';
import { processFileDeletions } from './file-records.js';
import { createApp } from './app.js';
import { db } from './db.js';
import { maybeAutoAdvance } from './rules.js';

const arg = (name: string) => { const i = process.argv.indexOf(name); return i > -1 ? process.argv[i + 1] : undefined; };
const wantsDemo = process.argv.includes('--demo') || process.env.DEMO === '1';
const demo = wantsDemo && process.env.NODE_ENV !== 'production' && !process.env.DATABASE_URL;
if (wantsDemo && !demo) throw Error('Sample accounts are restricted to local SQLite.');
if (process.env.NODE_ENV==='production') {
  const url = URL.parse(process.env.DATABASE_URL || '');
  if (!url || !['postgresql:','postgres:'].includes(url.protocol) || !process.env.MFA_ENCRYPTION_KEY || !process.env.ADMIN_PASSWORD || !process.env.ADMIN_EMAIL) throw Error('Missing or invalid deployment settings');
  if (process.env.DEPLOYMENT === 'demo') {
    if (url.pathname !== '/everjoy_dev' || url.username !== 'everjoy_portals') throw Error('Demo database required');
    // pgDriver upgrades require/prefer/verify-ca to verify-full for hosted Postgres.
    // Reject options that could bypass the verified TLS default for the hosted demo.
    const modes = url.searchParams.getAll('sslmode');
    if (modes.length > 1 || modes.some(mode => !['require', 'prefer', 'verify-ca', 'verify-full'].includes(mode)) ||
        url.searchParams.has('ssl') || url.searchParams.has('uselibpqcompat')) {
      throw new Error('The hosted demo database requires verified TLS.');
    }
    url.searchParams.set('sslmode', 'verify-full');
    process.env.DATABASE_URL = url.toString();
  }
}
// --port wins (local dev pins the API to 3001 behind Vite); hosts like Render/Railway set PORT.
const port = Number(arg('--port') || process.env.PORT || 3001);

const app = await createApp({ demo });
const server = app.listen(port, () => {
  console.log(`Everjoy Laundry running on http://localhost:${port} (${db.dialect === 'postgres' ? 'Postgres' : 'SQLite'}${demo ? ', demo data' : ''})`);
});

if(process.env.EVERJOY_OWNER!=='1'){
  startReporting();
  // Move orders to washing / ready on time, even when nobody is using the site.
  setInterval(() => maybeAutoAdvance(), 5 * 60_000).unref();

  setInterval(() => void processDataExports().catch(() => console.error('Data export worker unavailable')), 3000).unref();
  setInterval(() => void processPushQueue().catch(() => console.error('Phone notification worker unavailable')), 10_000).unref();
  let cleaningFiles = false;
  setInterval(async () => {
    if (cleaningFiles) return;
    cleaningFiles = true;
    try { await processFileDeletions(); }
    catch { console.error('Private file cleanup unavailable'); }
    finally { cleaningFiles = false; }
  }, 60_000).unref();
}

// Render and other hosts send SIGTERM before stopping or redeploying: finish requests, close the database.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    server.close(() => { void db.close().finally(() => process.exit(0)); });
    setTimeout(() => process.exit(0), 10_000).unref();
  });
}

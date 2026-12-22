import { migrateOrderChat, orderChat } from './order-chat.js';
import { customRoles } from './routes/custom-roles.js';
import {master} from './routes/master.js';
import { migrateAccess, ensureEmployeeAccess, authorizeEmployee } from './access.js';
import { employeeLoginRouter, migrateEmployeeLogin } from './employee-login.js';
import { pushRouter } from './push.js';
import { selectWorkspace, workingLocations, workspaceRouter } from './workspaces.js';
import type { AuthedRequest } from './auth.js';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { db, migrate } from './db.js';
import { appCors, csrf, initAuthSecret, mustChangePassword, session } from './auth.js';
import { serveFile } from './files.js';
import { ensureAdmin, seedDemo } from './seed.js';
import { maybeAutoAdvance } from './rules.js';
import { HttpError, errorHandler } from './util.js';
import { router as publicRoutes } from './routes/public.js';
import { router as studentRoutes } from './routes/student.js';
import { deliveryRouter } from './routes/delivery.js';
import { router as retailRoutes } from './routes/retail.js';
import { router as opsRoutes } from './routes/ops.js';
import { shiftRouter } from './routes/shift-close.js';
import { officeWorkflowRouter } from './routes/office-workflows.js';
import { router as adminRoutes } from './routes/admin.js';

/** Open the database (SQLite or Postgres), create tables, load the signing secret, and seed. */
export async function createApp({ demo = false } = {}) {
  if (demo && !process.env.DEMO_PASSWORD) throw new Error('Set DEMO_PASSWORD before starting demo mode.');
  // On Render use the documented hop count. Trusting every hop would accept
  // caller-supplied addresses for login and recovery rate limits.
  const tp = process.env.TRUST_PROXY;
  if (process.env.NODE_ENV === 'production' && tp === 'true') {
    throw new Error('Set TRUST_PROXY to the trusted proxy addresses or the verified number of proxy hops.');
  }
  await db.open();
  await migrate();
  await migrateOrderChat();
  await initAuthSecret();
  await migrateAccess();
  await migrateEmployeeLogin();
  await ensureAdmin(demo);
  if (demo) await seedDemo();
  await ensureEmployeeAccess();

  const app = express();
  app.disable('x-powered-by');
  // Which proxies may set X-Forwarded-For. Default: only a proxy on this machine (Nginx/Caddy), so a
  // client talking to Node directly can't fake its IP to dodge rate limits. On Render/Railway set TRUST_PROXY=1.
  app.set('trust proxy', tp === undefined ? 'loopback' : /^\d+$/.test(tp) ? Number(tp) : tp === 'true' ? true : tp === 'false' ? false : tp);
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(self)');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    // Leaflet requests OpenStreetMap tiles directly. Scripts, fonts and API remain first-party.
    res.setHeader('Content-Security-Policy', [
      "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob: https://tile.openstreetmap.org",
      "font-src 'self' data:", "connect-src 'self'", "media-src 'self' blob:", "worker-src 'self' blob:",
      "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'",
    ].join('; '));
    if (process.env.NODE_ENV === 'production') res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  });
  // Release assets live outside the Android bundle so the same library serves both apps.
  const library=path.resolve('stage-gifs');
  const stages=Object.fromEntries(['received','washing','ready','collected'].map(stage=>{
    const folder=path.join(library,stage);
    const names=fs.existsSync(folder)?fs.readdirSync(folder).filter(name=>/^[a-zA-Z0-9][\w-]{0,79}\.gif$/.test(name)).sort():[];
    return [stage,names.map(name=>stage+'/'+name)];
  }));
  app.use('/api/stage-gifs',express.static(library,{index:false,redirect:false,maxAge:0}));
  const api = express.Router();
  api.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  api.use(appCors, csrf, express.json({ limit: '100kb' }), session, mustChangePassword, selectWorkspace, authorizeEmployee);
  // Signed-in requests also move orders along (washing / ready) on time, at most once a minute.
  if (process.env.NODE_ENV !== 'test') api.use((req, _res, next) => { if ((req as { user?: unknown }).user) maybeAutoAdvance(); next(); });
  api.get('/access/workspaces', async (req, res) => { res.json({ rows: await workingLocations((req as AuthedRequest).user) }); });
  api.get('/me/stages', (_req,res)=>res.json(stages));
  api.get('/health', (_req, res) => res.json({ ok: true }));
  api.get('/files/:name', serveFile);
  api.use(employeeLoginRouter, master, customRoles, workspaceRouter, publicRoutes, studentRoutes, orderChat, retailRoutes, deliveryRouter, pushRouter, opsRoutes, adminRoutes, shiftRouter, officeWorkflowRouter);
  api.use((_req, _res, next) => next(new HttpError(404, 'Not found.')));
  app.use('/api', api);

  app.get('/', (_req, res) => res.json({service:'Everjoy Laundry API'}));
  app.use(errorHandler);
  return app;
}

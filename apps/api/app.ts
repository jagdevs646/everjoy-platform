import {migrateOwner,owner} from './owner.js';
import {observe,reporting,setupReporting} from './network-reporter.js';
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
  if (process.env.EVERJOY_BLANK_INSTALL === '1' && (process.env.DEMO === '1' || process.argv.includes('--demo') || demo))
    throw Error('Disable demo mode before starting a blank installation.');
  const limit = Number(process.env.API_MAX_IN_FLIGHT ?? 64);
  if (!Number.isSafeInteger(limit) || limit < 1) throw Error('Invalid API_MAX_IN_FLIGHT');
  const hub=process.env.EVERJOY_OWNER==='1';
  if(hub && (demo || process.env.NETWORK_KEY || process.env.NETWORK_ORIGIN || process.env.EVERJOY_BLANK_INSTALL!=='1' ||
    (!process.env.DATABASE_URL && !process.env.DB_PATH))) throw Error('Use a dedicated blank database for the owner site.');
  await db.open();
  if(hub){
    const existing=await db.get(db.dialect==='postgres'
      ? "SELECT 1 FROM pg_tables WHERE schemaname='public' AND tablename='schema_versions'"
      : "SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_versions'");
    if(existing && !await db.get("SELECT name FROM schema_versions WHERE name='network-owner-v1'"))
      throw Error('Use a new owner database, separate from any existing installation.');
  }
  await migrate(demo);
  if(hub){
    if(await db.get('SELECT id FROM workspaces LIMIT 1')) throw Error('Owner site requires a separate database without workspaces.');
    await migrateOwner();
  }else{
    if(await db.get("SELECT name FROM schema_versions WHERE name='network-owner-v1'")) throw Error('Use owner mode with this database.');
    await setupReporting();
  }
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
  api.use(appCors, csrf);
  api.get('/health', (_req, res) => res.json({ ok: true }));

  // Bound concurrent work before parsing bodies or borrowing a database connection.
  let active = 0;
  api.use((_req, res, next) => {
    if (active >= limit) {
      res.set('Retry-After','2').status(503).json({error:'The laundry server is busy. Please try again shortly.'});
      return;
    }
    active++;
    const release = () => {
      res.off('finish', release);
      res.off('close', release);
      active--;
    };
    res.once('finish', release);
    res.once('close', release);
    next();
  });
  // A separate readiness probe lets a monitor notice database outages too.
  api.get('/ready', async (_req, res) => {
    try {
      await db.get('SELECT 1 AS ok');
      res.json({ ok: true });
    } catch { res.status(503).json({ ok: false }); }
  });
  api.use(express.json({ limit: '100kb' }), session, mustChangePassword);
  if(hub){
    api.use('/owner',owner);
    api.use((req,_res,next)=>{
      if(!['/auth/employee/login','/auth/employee/verify','/auth/logout','/auth/me','/auth/password'].includes(req.path))
        return next(new HttpError(404,'Not found.'));
      if(req.path==='/auth/employee/login' && req.body?.portal!=='admin')return next(new HttpError(403,'Owner access only.'));
      next();
    });
  }else if(reporting())observe(api);
  api.use(selectWorkspace, authorizeEmployee);
  // Signed-in requests also move orders along (washing / ready) on time, at most once a minute.
  if (!hub && process.env.NODE_ENV !== 'test') api.use((req, _res, next) => { if ((req as { user?: unknown }).user) maybeAutoAdvance(); next(); });
  api.get('/access/workspaces', async (req, res) => { res.json({ rows: await workingLocations((req as AuthedRequest).user) }); });
  api.get('/me/stages', (_req,res)=>res.json(stages));
  api.get('/files/:name', serveFile);
  api.use(employeeLoginRouter, master, customRoles, workspaceRouter, publicRoutes, studentRoutes, orderChat, retailRoutes, deliveryRouter, pushRouter, opsRoutes, adminRoutes, shiftRouter, officeWorkflowRouter);
  api.use((_req, _res, next) => next(new HttpError(404, 'Not found.')));
  app.use('/api', api);

  if(hub)app.use(express.static(path.resolve('apps/owner/dist'),{dotfiles:'deny',setHeaders(res,file){
    res.setHeader('Cache-Control',file.includes(path.sep+'assets'+path.sep)?'public, max-age=31536000, immutable':'no-cache');
  }}));
  app.get('/', (_req, res) => res.json({service:'Everjoy Laundry API'}));
  app.use(errorHandler);
  return app;
}

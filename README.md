# Everjoy Laundry

Three Vite sites share React components in packages/web, business types in packages/shared and one Express API in apps/api. Derived from the existing Everjoy 2.0.9 codebase. Delivery is part of Staff. This is a separate demonstration system. Never use production credentials or the live database.

## Local setup

Use Node 24. Run `npm ci`, then `npm run dev` without DATABASE_URL. Local SQLite sample accounts use the password `Everjoy@123`. Use localhost on ports 5173 (campus EJ2026001), 5174 (STAFF1), 5175 (admin@everjoy.test, enroll an authenticator). API port 3001. Use distinct browser profiles for simultaneous sessions on localhost because cookies ignore ports. Run `npm run build` and `npm test -- --maxWorkers=3`. Tests use isolated SQLite and PGlite databases.

## Hosted demo

Each Vercel project uses apps/customer, apps/admin or apps/staff as its root with external workspace files included. The vercel.json files build from the shared lockfile and proxy /api to the demo Render instance. Cookies stay HTTP-only, secure on HTTPS and host-only. Optional VITE_STAFF_URL and VITE_ADMIN_URL links require fresh sign-in. Never expose backend secrets in VITE variables. The published Android app remains on the original service.

Render uses Node 24, npm ci --include=dev, npm start and /api/health. Set the variables in .env.example via hosting settings. Use a random 32-byte hex MFA key. Keep it backed up securely. The demo uses the Neon branch everjoy-platform-dev, database everjoy_dev and role everjoy_portals. Never connect to the inherited neondb. No customer data was copied into the app database. ADMIN_EMAIL and ADMIN_PASSWORD initialize the first administrator only. Use the Render environment to retrieve the bootstrap password privately, enroll an authenticator and change the password. Store staff accounts and allowed locations are configured in Team & access. Edit access to assign a specialist role or restrict permissions. For a manager, create an admin account with a real email and set its assigned locations. Do this before handing over credentials.

OTP needs an eligible verified address and a configured email transport or a trusted HTTPS SMS relay accepting bearer-authenticated JSON with mobile and code. Leave these off until approved. There is no new payment gateway.

## Database and recovery

Startup migrations in apps/api/db.ts, workspace-migration.ts, access.ts and employee-login.ts reuse users, students, customers and workspaces. Workspace IDs identify institutions. Student cards, email and login IDs are scoped per institution. Order account_tag captures campus, walk_in or retail at intake. Historical retail orders are classified by the linked account at migration time because earlier orders did not store registration state. Access changes use staff_workspaces and employee_access. TOTP enrollment is encrypted. Never export credentials to source control.

Before any later migration, take a PostgreSQL custom-format dump with pg_dump -Fc, back up private file storage and encryption keys separately, and rehearse pg_restore --no-owner on a fresh database. Compare counts, balances and orders, then test logins and permissions. Keep the old environment intact for rollback. For the demo, redeploy earlier Git revisions against a compatible database or restore to another development branch.

## Future VPS only

deployment/compose.yaml builds three static sites behind NGINX and the API on an internal network with PostgreSQL. Use a URL-safe hex database password. Validate with docker compose -f deployment/compose.yaml config --quiet. The web port binds to loopback. Before going live add an outer HTTPS reverse proxy with Let's Encrypt forwarding the original Host, restrict allowed hosts, provision a least-privilege database user, schedule encrypted offsite backups and perform restore testing. Route admin and staff prefixes to their respective sites and the primary hostname to customer. API requests use /api on each origin. No domains, paid hosting or production migration have been configured.

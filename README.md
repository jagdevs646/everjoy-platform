# Everjoy Laundry

Three Vite sites share React components in packages/web, business types in packages/shared and one Express API in apps/api. Derived from the existing Everjoy 2.0.9 codebase. Delivery is part of Staff. This is a separate demonstration system. Never use production credentials or the live database.

For a separate empty installation, use the [Everjoy launch prompt](docs/launch-prompt.md). It starts with the Super Admin and keeps the demo database separate.

For the separate owner website, see [Everjoy Network](docs/owner-network.md). It uses a dedicated installation and receives reports from explicitly connected businesses.

## Local setup

<!-- coderabbit-ai-generated:v1 -->

<!-- coderabbit-ai-generated-section:v1:c2ff28018122c6af6dabd1e8453816107199b02572ceb400ae3f40b2ca8453e8 -->

Use Node 24. Run `npm ci`, set a unique `DEMO_PASSWORD` in the API environment, then run `npm run dev` without DATABASE_URL. On a fresh database, sample accounts use `DEMO_PASSWORD`; set `ADMIN_PASSWORD` as well to use a different initial administrator password. Existing accounts keep their passwords when environment variables change. Use localhost on ports 5173 (campus EJ2026001), 5174 (STAFF1), 5175 (admin@everjoy.test, enroll an authenticator). API port 3001. Use distinct browser profiles for simultaneous sessions on localhost because cookies ignore ports. Run `npm run build` and `npm test -- --maxWorkers=3`. Tests use isolated SQLite and PGlite databases.

<!-- /coderabbit-ai-generated:v1 -->

## Hosted demo

Each Vercel project uses apps/customer, apps/admin or apps/staff as its root with external workspace files included. The vercel.json files build from the shared lockfile and proxy /api to the demo Render instance. Cookies stay HTTP-only, secure on HTTPS and host-only. Optional VITE_STAFF_URL and VITE_ADMIN_URL links require fresh sign-in. Never expose backend secrets in VITE variables. The published Android app remains on the original service.

Render uses Node 24, npm ci --include=dev, npm start and /api/health. Set the variables in .env.example via hosting settings. Use a random 32-byte hex MFA key. Keep it backed up securely. The demo uses the Neon branch everjoy-platform-dev, database everjoy_dev and role everjoy_portals. Never connect to the inherited neondb. No customer data was copied into the app database. ADMIN_EMAIL and ADMIN_PASSWORD initialize the first administrator only. Use the Render environment to retrieve the bootstrap password privately, enroll an authenticator and change the password. Store staff accounts and allowed locations are configured in Team & access. Edit access to assign a specialist role or restrict permissions. For a manager, create an admin account with a real email and set its assigned locations. Do this before handing over credentials.

OTP needs an eligible verified address and a configured email transport or a trusted HTTPS SMS relay accepting bearer-authenticated JSON with mobile and code. Leave these off until approved. There is no new payment gateway.

## Database and recovery

Startup migrations in apps/api/db.ts, workspace-migration.ts, access.ts and employee-login.ts reuse users, students, customers and workspaces. Workspace IDs identify institutions. Student cards, email and login IDs are scoped per institution. Order account_tag captures campus, walk_in or retail at intake. Historical retail orders are classified by the linked account at migration time because earlier orders did not store registration state. Access changes use staff_workspaces and employee_access. TOTP enrollment is encrypted. Never export credentials to source control.

Before any later migration, take a PostgreSQL custom-format dump with pg_dump -Fc, back up private file storage and encryption keys separately, and rehearse pg_restore --no-owner on a fresh database. Compare counts, balances and orders, then test logins and permissions. Keep the old environment intact for rollback. For the demo, redeploy earlier Git revisions against a compatible database or restore to another development branch.

## Future VPS only

deployment/compose.yaml builds three static sites behind NGINX and the API on an internal network with PostgreSQL. Use a URL-safe hex database password. Validate with docker compose -f deployment/compose.yaml config --quiet. The web port binds to loopback. Before going live add an outer HTTPS reverse proxy with Let's Encrypt forwarding the original Host, restrict allowed hosts, provision a least-privilege database user, schedule encrypted offsite backups and perform restore testing. Route admin and staff prefixes to their respective sites and the primary hostname to customer. API requests use /api on each origin. No domains, paid hosting or production migration have been configured.

## Separate Android apps

Each Android installation has its own package, secure token storage, launcher name and icon. Customers include campus students. The Staff app includes delivery. The existing production app retains its original package and data.

| App | Android application ID | Build command |
|---|---|---|
| Customer | com.everjoy.laundry.customer | `npm run android -- customer --release` |
| Staff | com.everjoy.laundry.staff | `npm run android -- staff --release` |
| Admin | com.everjoy.laundry.admin | `npm run android -- admin --release` |

Use Node 24, JDK 21, Android SDK 36, JAVA_HOME and ANDROID_HOME. Run npm ci. Set VITE_API_BASE=https://everjoy-platform-api.onrender.com for this demonstration. Supply EJ_KEYSTORE as an absolute path outside this repository, EJ_KEY_ALIAS, EJ_KEYSTORE_PASSWORD and EJ_KEY_PASSWORD through your private build environment. Keep each package on its signing key for subsequent updates. Increase versionCode from 28 for the next build. Use --bundle for Play bundles or --web for a Capacitor sync only. Build sequentially as all three use the same native source tree and temporary dist folder. The last synced app and EJ_PORTAL must match. Always use the wrapper commands above.

The first demo APKs use the existing 2.0.9 Android shell with a new package identity, launcher resources and freshly built portal assets. The native DEX and Capacitor plugin list match the original. No separate Firebase app registrations have been configured. Register the relevant package IDs before enabling Android push. Use new dedicated private release keys before first production distribution of these new package names.

## Website downloads

The signed Android installers in `installers/` are public downloads. The Vite build packages only the matching APK for Customer and Staff, and all three for Admin. The Get Apps link appears only at sign-in and leads to #/downloads. Account access still requires authentication. Native builds omit the installers. For an update, verify the package and signer, replace the matching APK and regenerate Everjoy-Android-SHA256.txt with `sha256sum Everjoy-*.apk` from that directory. Rebuild the affected website and Admin.

## Workspace administration

Enter the full street address when creating a campus or retail outlet. Existing workspaces can add it under Edit. Names may repeat. Address comparisons ignore capitalization and extra spaces.

Under Administration, open Prices & services or Payments. Choose Edit & assign, select the locations, review the changes and save. Unchecked locations retain their rates unless you explicitly remove a service. Each location retains its own service IDs and order history. When changing a UPI ID, replace or remove any QR linked to the old recipient.

Workspace creation and edits have their own URLs under Workspaces. The full address is required. You can place a map pin or enter coordinates. A super admin can remove a workspace by entering its code and their current password. Resolve pending orders and pickups first and keep another active workspace available. Removing a workspace revokes operational access and archives its records. The workspace code stays reserved. The first new campus or outlet without a template uses standard prices.

Prices & services and Payments use full-page editors. Expand Workspaces at the bottom to search and select locations. Review the selected codes before saving.

## First campus drop-off

Students added from Excel or by the office claim their account with a code and submit a profile photo during setup. The first New order scan or manual lookup opens a photo and university ID check. Staff with student and approval permissions can approve the displayed photo or choose a rejection reason. Rejection keeps the account active. The student can replace the photo in Profile, then staff can refresh and check it again.

The API checks the current photo under a student lock and records the decision in Activity. Pending or rejected photos block new orders. Changing a reviewed photo starts a fresh review. Hostel plan changes and repeat imports preserve the decision. Existing students with a non-cancelled, non-deleted order keep their prior access. Self-registration continues to use its own registration review.

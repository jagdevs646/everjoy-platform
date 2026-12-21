# Everjoy pre-launch security review

**Scope.** The Everjoy demo repository at baseline commit `7582c75`, including the merged CodeRabbit fixes, all three web portals, the shared API, and the hosted demo configuration. Hosting checks used public health and header responses, Render environment variable names, and Neon database role metadata. Application tests used isolated SQLite and PostgreSQL via PGlite.

**Release status.** The fixes below are in the working tree. The hosted demo currently runs its deployed revision. The three web portals and API health routes returned HTTP 200 on the final check. The API returned a transient 502 during an earlier check.

| # | Checklist item | Review result |
|---|---|---|
| 1 | Authentication | Student, retail and staff sign-in flows use server-validated sessions. Admin sign-in has an authenticator challenge. Revocation, reset and native session behavior are covered by tests. |
| 2 | API keys | Checked client build inputs and server-side environment usage. Render lists the expected backend database and MFA configuration names. Values were outside the scope of the check. |
| 3 | Database | Verified that `everjoy_portals` on the isolated `everjoy_dev` branch database has no superuser, database creation, role creation or row-security bypass rights and is outside the Neon admin role. Hosted demo startup now requires verified TLS. The separate VPS example uses a private Docker network and a Postgres bootstrap role. Its production grants, backup recovery and network restrictions still need review if that setup is used. |
| 4 | HTTPS | Confirmed HTTP redirects to HTTPS for the public API and three portals. Vercel serves HSTS. |
| 5 | Password hashing | Passwords use bcrypt, with the password byte limit validated server-side. |
| 6 | Server validation | Reviewed Zod request schemas and upload validation. Oversized JSON now returns 413. Missing CSRF headers are rejected before JSON parsing. |
| 7 | XSS | Reviewed React rendering and searched for raw HTML sinks in portal code. Added a Content Security Policy that restricts scripts to the portal origin and lists the sources used for images, fonts, maps and media. |
| 8 | Suspicious activity | Reviewed employee login records and activity logging. Unexpected production errors now log status, method and a bounded error code. External alert routing and on-call notification delivery were outside the verified configuration. |
| 9 | Admin routes | Admin routes require the admin role. Employee permissions and workspace scope also apply. Existing tests cover role and cross-campus restrictions. |
| 10 | SQL parameters | Reviewed representative login, workspace, order and report queries. Values are parameterized, with generated SQL fragments derived from validated scopes or application constants. |
| 11 | Environment variables | Confirmed the hosted demo lists the required configuration names. Startup validates the demo database and role, and now rejects an unrestricted production proxy trust setting. |
| 12 | Rate limiting | Reviewed login, recovery and confirmation limits. Some request counters are in-process. Persisted limits exist for employee failures, OTP attempts and order sign-offs. |
| 13 | CORS | The API allowlists native origins and omits credentialed CORS. API responses now vary on Origin consistently. |
| 14 | Security headers | Added CSP, Permissions Policy and Cross-Origin-Opener-Policy to the three web portals and the Nginx configuration. |
| 15 | Session cookies | Reviewed HttpOnly, SameSite=Lax and production Secure flags. Unreadable cookie values now resolve to a signed-out session. |
| 16 | CSRF | State-changing API requests require the application's custom header. Cross-origin responses are limited by the native CORS allowlist. |
| 17 | Password reset expiration | Password recovery uses expiring, single-use challenges with attempt limits and session invalidation. Hosted delivery depends on a configured email or SMS transport. |
| 18 | Uploads | Reviewed image MIME allowlisting and signature checks, upload caps, multipart field limits and bounded Excel processing. |
| 19 | Prices and payments | Prices and invoice totals come from the server. Billing permissions and payment-window checks apply. UPI and cash payment confirmation depends on staff verification. Automatic bank settlement confirmation is outstanding. |
| 20 | Debug mode | Production startup prevents sample account seeding. Unexpected errors return generic messages. |
| 21 | Dependencies | Updated ExcelJS's archive dependencies to remove the remaining `glob` advisory. The resolved lockfile returned zero known advisories from `npm audit`. |
| 22 | Unused packages | Reviewed package references, including the documented Capacitor asset generation command. Kept dependencies used by the application, tests or release scripts. |
| 23 | Exposed files | Reviewed tracked public assets and deployment output. Protected profile images, complaint photos and signatures now use `Cache-Control: no-store`. Public APKs and guides are intentional. |
| 24 | Git history | Gitleaks scanned 69 commits across available refs with redaction enabled and reported no findings. Pattern scans have limited coverage for unknown secret formats. |
| 25 | Key rotation | The scan did not identify a credential requiring rotation. Production signing key custody and vendor access reviews were outside the evidence available here. |
| 26 | Security review | Reviewed the merged CodeRabbit baseline and checked source, deployment settings, database role metadata and public HTTP behavior. |
| 27 | Tests | All 436 automated tests passed, including new coverage for private file cache headers, early API rejection and unreadable cookies. Confirmed invalid TLS and proxy settings fail at startup. Built all three portals and checked the login pages and customer landing page in Chromium with the new CSP. The smoke test used stubbed API responses. |
| 28 | Report | This document records findings, fixes and verification limits. |

## Remaining launch checks

- Publish the reviewed changes and verify the headers and protected flows on the deployment that will serve customers.
- Confirm Render or another monitoring service sends alerts to the responsible team. Verify backup recovery and production database grants for the intended environment.
- Verify the campus email or SMS challenge transport works with any campus that requires it. The inspected Render service listed no dedicated mail or SMS variables among its direct settings.
- Reconcile UPI payments against merchant bank records until an authenticated bank integration is available.

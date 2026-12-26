# Everjoy Network

The owner website manages multiple independent Everjoy installations. A reporting connection represents one business including all campuses and retail outlets in that installation. Use separate installations for unrelated businesses. A website address alone cannot connect an external product.

## Run the owner website

Use Node 24 and the repository dependencies. Use a dedicated environment, a different host from any laundry, and a fresh database. Keep demo mode off. Never reuse a laundry database, JWT secret or MFA encryption key.

1. Run `npm run build:owner` at the repository root. The owner API also serves the resulting site at its root. For frontend development `npm run dev:owner` uses port 5176 and proxies to 3002.
2. Set the following **server-only** variables through a local private environment or a hosting secret manager. Keep the two mode flags set on restart. Never commit secrets or put them in VITE variables.
3. Run `npm start -- --port 3002` for local use or `npm start` behind a trusted HTTPS proxy with PORT configured. Use a separate browser profile for local testing since cookies ignore port numbers.
4. Sign in with the registered owner email, enroll the authenticator and change the initial password. Keep recovery details private. The directory starts empty. Only the original ADMIN Super Admin can view or change it.

| Variable | Value |
| --- | --- |
| EVERJOY_OWNER | 1 |
| EVERJOY_BLANK_INSTALL | 1 |
| ADMIN_EMAIL | Owner's real email |
| ADMIN_PASSWORD | Strong unique initial password |
| DB_PATH | Local only, e.g. data/owner.db. Keep DATABASE_URL unset for SQLite. |
| DATABASE_URL | Hosted PostgreSQL only, dedicated empty database with verified TLS |
| MFA_ENCRYPTION_KEY | Persist a unique 32-byte random key as 64 hex characters. Required in production. |
| NODE_ENV, DEPLOYMENT | Set both to production on a real host. Use the proxy's correct TRUST_PROXY setting. |

Back up the whole owner database and encryption key separately. Restrict owner access, redact request headers and bodies in logs, and protect both the dashboard and reporting traffic with HTTPS. Use a domain you control. The directory contains confidential commercial data. No hosting, payments, or paid monitoring are provisioned by this feature.

## Connect a laundry

1. Obtain permission for aggregate reporting. Explain the collection of focused time, errors and financial totals to the business and its users. Review retention, privacy and access requirements first.
2. In **Add business**, enter the name and optional business contact, public portal and app links, and a safe database label. These links are directory entries. They never supply passwords or authorize remote access.
3. Copy the one-time key straight to the business API secret manager as NETWORK_KEY. Set NETWORK_ORIGIN to the owner's HTTPS origin without a trailing slash or path. HTTP localhost is accepted only outside production. Leave EVERJOY_OWNER unset on the business API. Use a single active reporter per business.
4. Run the updated Everjoy API and portal builds for this business. It sends the current and previous month to `POST /api/owner/report` on startup and every five minutes. The owner's website refreshes every minute. Missing check-ins for 15 minutes mark a connection stale. A check-in proves the reporter and database ran, not that each website or app is reachable. Sleeping hosts can miss check-ins.
5. Under **Connection**, check the database engine, version, storage and last report. Compare the totals with the business register. Rotate the key if needed. Disconnect revokes the key immediately. Remove both reporter variables and restart the business API to stop local usage sampling and retries.
6. For other software an authorized adapter must implement the strict report schema in `packages/shared/network.ts`. Send a JSON array with one or two reports, X-EJ set to 1 and X-Business-Key set to the private server key. No business ID is accepted. Its key determines the destination. Use synchronized clocks and INR amounts in integer paise.

## Understand the numbers

- Sales count non-cancelled orders marked paid, grouped by the order's intake month. This is neither accounting profit nor a bank settlement report. External subscriptions, retained payments on cancelled orders and unrecorded work are excluded. Previous-month totals can change as orders settle. Older periods keep their last received values.
- Customers are active registered retail and approved, claimed campus accounts. A person registered in two businesses counts twice. Customers, locations, database size, file bytes, outstanding complaints, ready orders and late orders are snapshots at reporting time, including when refreshing the preceding month. File bytes can overlap with database size. Storage excludes backups and provider overhead.
- Portal activity estimates signed-in, visible, focused time in five-second samples, stopping after two idle minutes. Multiple devices, blocked reports and short sessions affect accuracy. Error totals include reported browser failures, network retries, API failures, access denials and rate limits. They are best-effort signals, not a count of unique users or a payroll measure. No order contents, stack traces, customer names or database credentials are sent.
- Reviews track follow-up by month. New failures, reduced sales or order counts, increasing shift gaps, late orders and complaints can reopen a review. Check **History** for changes. The accepted shift gap sums absolute differences between counted and expected cash and verified and recorded UPI. Shifts use the UTC end month. No accepted shifts means no reconciliation evidence.

## Check fees

In **Platform fees**, choose a month and business. Set rates effective that month until the next saved agreement. Changes to past rates recalculate the applicable months. Set unused fields to zero. The expected amount combines the monthly fee, the per-order fee times non-cancelled orders, and the agreed percentage of paid sales rounded to the nearest paisa. A missing report or agreement leaves the fee unknown.

For example, ₹1,000 monthly plus ₹2 on 500 orders and 1% of ₹60,000 paid sales gives ₹2,600. Record actual bank receipts against the appropriate billing month using unique references. A ₹2,000 receipt leaves ₹600 outstanding. Void mistakes to retain history. No charge, refund, tax invoice or automatic suspension is triggered.

Export the selected records to CSV. Compare with merchant settlement statements, accepted shifts, cancelled orders and the signed agreement before invoicing. A reporter under the business's control can omit or alter information. Secure independent settlement feeds or owner-controlled reporting are required for stronger assurance.

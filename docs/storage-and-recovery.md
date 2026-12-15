# Storage and recovery

Everjoy keeps operational records in SQL. The web and native clients use the same authenticated API. **Admin → Data exports** prepares CSV reports in the background for the chosen workspace. Order reports accept an inclusive date range. The recent list shows the signed-in administrator's jobs for that scope. Reports expire after 24 hours, and the worker deletes expired data. Each report is capped at 64 MiB. Use a shorter date range for large order reports.

The whole-business backup action remains available for legacy workflows. The JSON path writes keyset-paged results to a permission-restricted temporary file and keeps a consistent database snapshot. It supports one preparation per server and caps the result at 512 MiB. Media are resolved through the same storage reader and embedded for compatibility. Treat this download as sensitive recovery material. It excludes server secrets and is not a complete database recovery procedure.

## Production baseline

On 10 December 2026, Neon reported approximately 3,001 student rows, 6,075 user rows, 49 order rows and one file row. Its estimated relation sizes included 3.03 MB for students, 2.16 MB for users and 0.38 MB for files, including indexes and auxiliary storage. The configured Neon restore history was six hours. Render's service environment had no object storage keys. Use the production equivalents of the aggregate inventory queries and application timings before choosing new SQL indexes.

## Private bucket pilot

Provision a dedicated private S3-compatible bucket with encryption, restore-compatible retention, and versioning where supported. Use a service identity limited to the Everjoy prefix in that bucket. Verify region and retention before storing student data. Keep the bucket and file versions available for as long as retained PostgreSQL backups can reference them.

Set the following in Render through its environment settings. Use secret values for the credential fields.

| Key | Purpose |
|---|---|
| `OBJECT_STORAGE_BUCKET` | Private bucket name |
| `OBJECT_STORAGE_REGION` | Signing region for the S3 endpoint |
| `OBJECT_STORAGE_ENDPOINT` | HTTPS endpoint for a compatible provider. Leave unset for AWS S3. |
| `OBJECT_STORAGE_ACCESS_KEY` | Restricted service access key |
| `OBJECT_STORAGE_SECRET_KEY` | Restricted service secret |
| `OBJECT_STORAGE_PATH_STYLE` | Set to 1 only when the provider requires path-style requests |
| `OBJECT_STORAGE_WRITE_WORKSPACES` | Comma-separated numeric workspace IDs. Leave empty for database writes. |

Deploy with writes disabled first. On an isolated production-shaped database and private test bucket, run the copy and verify commands below. Enable writes for one workspace after verifying private uploads, authenticated reads, UPI QR decoding, historical signature verification and photo replacement. Keep credentials active when turning new object writes off. The reader still needs them for already uploaded files. Avoid rolling back to a release whose file reader predates object storage once object writes begin.

## Backfill and cleanup

Use an operator shell pointed at the intended database and bucket. The copy command uses the additive schema installed by application startup. Run one batch at a time. Use each returned `after` value on the next call. Stop when `scanned` or `verified` is zero. A failed batch can be repeated using its original start ID.

```text
npx tsx scripts/storage-maintenance.ts inventory 1
npx tsx scripts/storage-maintenance.ts copy 1 0 20
npx tsx scripts/storage-maintenance.ts verify 1 0 20
```

The copy path retains legacy database bytes and verifies downloaded object bytes against SHA-256 before publishing the object reference. Resolve any unresolved references against the original protected upload directory before cutover. With `UPLOAD_DIR` pointed at that directory, import a referenced file using `npx tsx scripts/storage-maintenance.ts copy-disk WORKSPACE FILE_NAME`. The command leaves the disk copy in place. Keep a dated reconciliation of counts by workspace and do a recovery drill before approving any legacy blob removal. No automated blob removal is scheduled.

Replacing or explicitly removing a photo removes its application reference immediately. Its published object is eligible for physical deletion after seven days, with retries on provider failure. Coordinate that interval with recovery retention. Review objects stranded by an interrupted upload against the current database and retained recovery backups before cleanup. Never configure an automatic expiry policy on the active file prefix.

## Restore rehearsal

1. Establish approved retention and recovery objectives. Confirm the configured Neon history and schedule encrypted portable `pg_dump --format=custom` backups to a separate private recovery destination if the history window alone falls short. Use a direct PostgreSQL connection and protect exported credentials and keys.
2. Record the database backup time and the protected set of matching object versions or immutable object copies. Back up deployment secrets separately under the approved recovery access policy.
3. Restore to an isolated PostgreSQL instance or Neon branch and use a private recovery bucket. Disable new object writes in the restored application, and set `OBJECT_STORAGE_CLEANUP_DISABLED=1`, and keep it isolated from real email delivery. Reapply only the recovery environment needed to sign in and read files.
4. Compare record counts, order and invoice totals, GST and payment summaries, student-hostel relationships, and file checksums with the recorded snapshot. Open a stored signature and verify its evidence hash. Test restore of a photo replaced after the snapshot.
5. Record actual data loss window and restore time. Confirm the original system can keep operating while the drill runs and before any legacy blob removal.

The deployment of scheduled portable backups and a production recovery drill needs the approved recovery destination. A database snapshot on its own only captures objects by reference. Recovery access to the matching versions or copies is required.

## Portable archive and scaling checks

Run the operator scripts from the repository checkout. The backup command requires a direct PostgreSQL URL in `EVERJOY_BACKUP_DATABASE_URL`, PostgreSQL client tools compatible with the source, GNU tar, OpenSSL 3, and the existing read-only object storage configuration. It exports a PostgreSQL snapshot and uses that same snapshot to identify and checksum the exact versions of all object-backed files. Missing legacy references or mismatched object bytes fail the backup. Imported database-only files are included in the database dump.

Use a backup signer certificate and its private key in `EVERJOY_BACKUP_SIGNER_CERT` and `EVERJOY_BACKUP_SIGNER_KEY`. Give the backup operator only the public recovery recipient certificate. Keep its private key at the recovery destination and configure restore with an independently trusted copy of the signer certificate. Keep the signing and recovery keys separate.

```sh
npx tsx scripts/recovery.ts backup /private/backups/everjoy-date.cms /private/keys/recovery.crt
npx tsx scripts/recovery.ts restore /private/backups/everjoy-date.cms /private/keys/recovery.crt /private/keys/recovery.key
npx tsx scripts/storage-benchmark.ts
```

The resulting CMS archive is signed and encrypted, and publishes only after the full write. Use restricted, encrypted scratch space selected via `TMPDIR`, with room for the dump, media, and temporary packaging. The snapshot contains private business records and application authentication data. Choose a dedicated destination and configure retention and scheduling there. Monitor delivery, record the backup timestamp and test restore before relying on a scheduled job.

Restore first verifies the archive signature, then loads the dump into a fresh loopback PostgreSQL database named `everjoy_restore_…` provided in `EVERJOY_RESTORE_DATABASE_URL`. Keep the target isolated from production traffic, notification providers and original object-storage credentials. Verified media are reattached as database bytes so a rehearsal can work with the original object bucket disconnected. Follow the copy process above with a new recovery bucket before moving the files out of the restored database. A failed attempt after the dump was loaded leaves the target unsuitable for reuse. Start again with a fresh target.

The benchmark defaults to a separate in-memory PostgreSQL fixture. To use a local PostgreSQL server, set `EVERJOY_BENCHMARK_DATABASE_URL` to a fresh loopback database named `everjoy_benchmark_…`. It measures 3,000, 10,000 and 30,000 synthetic students and matching orders, with p95 for student search, deep student/register pages and staff reports plus a timed student CSV export. It measures local application and query cost. Run the equivalent workload on a production-shaped isolated branch to include Neon and Render network, compute and memory costs.

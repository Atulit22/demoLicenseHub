# Backup and restore

**Status: PREPARED, not yet performed against a managed database.** Neon (or any managed PostgreSQL) has not been touched, and `pg_dump` / `pg_restore` are not installed on the development machine, so no logical dump has been restored here. What is verified locally is the **check that proves a restore is good** (`npm run restore:verify`). Nothing in this file has been run against production data. Any Neon operation (creating a branch, a restore, a dump) needs the owner's explicit approval.

## What must be backed up

1. **PostgreSQL**: every table. Orders, payments, refunds, licence inventory (encrypted), assignments, the audit log, the email outbox and the job history are all in it.
2. **`ENCRYPTION_KEY`** (32 random bytes, base64): the licence keys in the database are AES-256-GCM ciphertext. A restored database without the same key holds keys nobody can read, and there is no recovery. Keep the key in the host's secret store **and** a second copy offline with the owner, never beside the database backups. Rotating it is not implemented (backlog Q6): do not change it without a re-encryption plan.
3. Not in the database and not needed for a restore: `JOBS_SECRET`, the payment and SMTP credentials (re-issue them), and uploaded images if any are stored outside the database (see `docs/IMAGES.md`).

## Routine

| What | How | Where it is kept |
|---|---|---|
| Point-in-time recovery | the managed database's own PITR (7+ days). On Neon, restoring is a branch created at a chosen time: **APPROVAL REQUIRED** to create or promote one. | the provider |
| Nightly logical backup | `pg_dump --format=custom --no-owner --no-acl "$DATABASE_URL" > licensehub-$(date -u +%F).dump`, encrypted, 30 days | off the database host |
| Monthly restore drill | the procedure below, into a **disposable** database | |

## Restore drill (disposable database only, never the live one)

1. Create an empty disposable database and restore into it: `createdb licensehub_restore_check` then `pg_restore --no-owner --dbname=licensehub_restore_check licensehub-YYYY-MM-DD.dump` (or, on Neon, a branch from a point in time).
2. Verify it, with the **production** key and the restored database's URL (read-only; prints no key and no credentials):
   ```
   DATABASE_URL=postgresql://.../licensehub_restore_check ENCRYPTION_KEY=<production key> npm run restore:verify -- --expect-orders <n> --expect-keys <n>
   ```
   The two counts are what the live database showed when the dump was taken (Admin > Orders total, Admin > Licences total); omit them if unknown.
3. Pass criteria, all four: every repository migration applied and none unfinished; every integrity invariant holds (the same set the hourly `checkIntegrity` job runs); a sample of stored keys decrypts with the key **and** reproduces its stored fingerprint; the counts match. Exit code 0.
4. If a migration is reported missing (a dump older than the code), run `npm run db:migrate` against the disposable database and verify again.
5. Optionally point a staging deployment at the restored database with the production key and confirm that an existing customer can reveal a delivered key. Never point a deployment with real payment credentials at a restored copy.
6. Record the date, the dump or branch, the application commit, the verify output and who ran it. Drop the disposable database.

## Recovering production

`docs/OPERATIONS.md`, "Recovery". In short: stop the app (or put it in maintenance), restore, run `npm run db:migrate`, run `restore:verify` against the restored database before pointing the app at it, start the app, then compare the payments of the gap in the Stripe and PayPal dashboards with Admin > Payments and re-send any webhooks the provider shows as failed. The `settleStalePayments` and `reconcilePayments` jobs repair or report the rest.

## What the local drill proved (2026-12-13) and what it did not

`docs/verification/logs/2026-12-13-restore-verify-drill.log`: on a disposable embedded PostgreSQL with the 32 repository migrations, fixtures and 10 stocked keys, `restore:verify` passed with the right key and the expected key count; and failed, with exit code 1, for (a) a wrong `ENCRYPTION_KEY` (0 of 5 keys readable), (b) one corrupted ciphertext (4 of 5), (c) a missing migration. It did **not** restore a dump (no `pg_dump`), did not use a managed database, did not exercise PITR, and sampled at most 5 keys: a partial corruption elsewhere would not be seen. An earlier session recorded a cold file-copy backup of the embedded data directory that started and read correctly; that is a different mechanism from `pg_dump`.

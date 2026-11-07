# Operations: health, jobs, backups and recovery

## Health

`GET /api/health` returns `200 {"status":"ok","database":true,...}` when PostgreSQL answers and `503` otherwise. Point the host's
load-balancer health check and an external uptime monitor at it. It never reveals versions, hosts or secrets.

## Scheduled jobs

See `docs/JOBS.md`. In production schedule, with `Authorization: Bearer $JOBS_SECRET`:
`send-emails` every minute, `settle-stale-payments` every 5 minutes, and the remaining maintenance jobs as listed there.
Admin > Jobs shows the last run of each and the email queue (including dead letters).

## Backups

Everything that matters is in PostgreSQL **plus** `ENCRYPTION_KEY`. The licence keys in the database are encrypted with it: a backup restored
without the same key yields keys nobody can read. Keep the key in a secrets manager, with a second copy held offline by the owner, never next
to the database backups.

Recommended:

1. Use the managed database's point-in-time recovery (7+ days) if the host offers it.
2. In addition, a nightly logical backup kept off the database host, encrypted, retained 30 days:
   ```
   pg_dump --format=custom --no-owner --no-acl "$DATABASE_URL" > licensehub-$(date -u +%F).dump
   ```
3. Monthly restore drill into a disposable database (never the live one), then check it:
   ```
   createdb licensehub_restore_check
   pg_restore --no-owner --dbname=licensehub_restore_check licensehub-YYYY-MM-DD.dump
   DATABASE_URL=postgresql://.../licensehub_restore_check npx prisma migrate status   # must say "up to date"
   ```
   and confirm in a staging deployment pointed at it (with the production `ENCRYPTION_KEY`) that an existing customer can reveal a key.

## Recovery

- **Application crash / redeploy**: nothing is lost; payments arrive by webhook and are retried by the provider; idempotency makes retries safe.
- **Missed webhook**: the `settle-stale-payments` job asks the provider about payments left pending and settles them.
- **Paid but not fulfilled** (stock ran out): the order shows "fulfilment failed" in Admin > Orders and Admin > Exceptions; import keys, then use
  "Retry fulfilment" on the order.
- **Restore from backup**: stop the app, restore, run `npm run db:migrate`, start the app, then compare recent payments in the provider dashboard
  with Admin > Payments and re-send any webhooks from the provider for the gap.

## Logs

The server writes one JSON line per event to stdout (`src/server/logger.ts`): ship stdout to the host's log service and alert on `"level":"error"`.
Licence keys, tokens and passwords are never logged.

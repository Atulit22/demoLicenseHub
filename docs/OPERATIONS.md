# Operations: health, jobs, backups and recovery

## Health

`GET /api/health` returns `200 {"status":"ok","database":true,...}` when PostgreSQL answers and `503` otherwise. Point the host's
load-balancer health check and an external uptime monitor at it. It never reveals versions, hosts or secrets.

## Scheduled jobs

On Netlify the schedules below are configured in `netlify/functions/` (docs/NETLIFY.md).

See `docs/JOBS.md`. In production schedule, with `Authorization: Bearer $JOBS_SECRET`:
`sendEmails` every 5 minutes, `releaseExpiredReservations` and `settleStalePayments` every 10 minutes, `alertOperators` every 15 minutes and `checkIntegrity` and `reconcilePayments` hourly (docs/JOBS.md) (names are case-sensitive; the
list in `docs/JOBS.md` is the registry in `src/server/jobs/index.ts`).
Admin > Jobs shows the last run of each and the email queue (including dead letters). Each dead letter is also on Admin > Exceptions with a "Send again" action; fix the mail provider first, because a re-sent message gets one attempt only.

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
   then `DATABASE_URL=<that database> ENCRYPTION_KEY=<production key> npm run restore:verify` (read-only; docs/BACKUP-RESTORE.md), and confirm in a staging deployment pointed at it (with the production `ENCRYPTION_KEY`) that an existing customer can reveal a key.

## Recovery

- **Application crash / redeploy**: nothing is lost; payments arrive by webhook and are retried by the provider; idempotency makes retries safe.
- **Missed webhook**: the `settleStalePayments` job asks the provider about payments left pending and settles them.
- **Payment with no provider reference** (exceptions `payment_reference_missing`, `payment_reference_unsaved`, `payment_unmatched`, `payment_start_unknown`): not recovered automatically unless a signed provider event arrives. Follow `docs/PAYMENTS-STRIPE.md`, "A payment with no provider reference".
- **A refund or dispute made outside LicenseHub** (Stripe Dashboard, another integration, a customer's bank): detected and put in front of you as a *provider case*
  (Admin > Exceptions, exceptions `provider_refund_external`, `provider_refund_unresolved`, `provider_dispute_open`, `provider_dispute_unresolved`), and refunds
  for that payment are held. Nothing else is changed automatically. Follow `docs/PAYMENTS-STRIPE.md`, "Refunds and disputes made outside LicenseHub". Set
  `OPS_ALERT_EMAIL`, otherwise nobody is emailed. If Stripe cannot be read, `provider_activity_lookup_failed` is raised and Stripe retries.
- **Paid but not fulfilled** (stock ran out): the order shows "fulfilment failed" in Admin > Orders and Admin > Exceptions; import keys, then use
  "Retry fulfilment" on the order.
- **Restore from backup**: stop the app, restore, run `npm run db:migrate`, start the app, then compare recent payments in the provider dashboard
  with Admin > Payments and re-send any webhooks from the provider for the gap.

## Logs

The server writes one JSON line per event to stdout (`src/server/logger.ts`): ship stdout to the host's log service and alert on `"level":"error"`.
Licence keys, tokens and passwords are never logged.

## Integrity check

`POST /api/internal/jobs/checkIntegrity` (hourly, see `docs/JOBS.md`) runs the same invariants the test suite checks after every lifecycle
step (`src/server/repositories/integrity.ts`): no key sold without an assignment or to two lines, no available key still carrying a
reservation, no key held for an order that ended, every fulfilled line holding exactly its quantity of licences, replacements consistent,
refunds adding up and never exceeding the payment, and every stored key encrypted. It is **read-only**: it never corrects anything.

A failure is a critical `integrity_violation` on Admin > Exceptions with the check's name, the count and up to 20 row ids (internal ids
only). The same set of rows seen again stays one exception; a different set raises a new one. When the check passes again its exceptions
close by themselves. What to do: do **not** edit rows to make it pass. Find how the state arose first (the order's status history, the
licence's audit trail on Admin > Licences, the job runs, application logs), because it means a code path or a manual change broke a rule
the application otherwise guarantees. Correct the data only once the cause is understood, and record what was done.

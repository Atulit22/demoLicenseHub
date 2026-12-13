# Background jobs and the email outbox

LicenseHub has no in-process timers. The host's scheduler calls one authenticated endpoint per job; every call runs that job once
and is recorded in the `JobRun` table (visible at **Admin ▸ System ▸ Jobs**).

```
POST /api/internal/jobs/<name>
Authorization: Bearer <JOBS_SECRET>
```

| Job | Schedule | What it does |
|---|---|---|
| `sendEmails` | every 5 minutes | Delivers queued transactional email with retries and backoff. |
| `releaseExpiredReservations` | every 10 minutes | Cancels unpaid orders whose hold (30 to 120 minutes, `PAYMENT_HOLD_MINUTES`) has run out (reason "reservation expired") and returns any other lapsed holds to stock. |
| `settleStalePayments` | every 10 minutes | Asks the payment provider about payments never settled, applies the answer, and gives up on any still open after 24 h (docs/ORDER-LIFECYCLE.md). |
| `reconcilePayments` | every hour | Read-only towards the providers: compares each payment of the last 7 days (up to 200 per run) with what Stripe or PayPal holds now (status, amount, refunded total) and raises `payment_reconciliation_mismatch` (critical) or `payment_refund_mismatch` (warning) on Admin > Exceptions; they close themselves when a later run agrees. Stores the provider's transaction id (Stripe payment intent, PayPal capture) when missing. Money the provider holds for a payment Tresbizz had closed goes through the normal late-capture path (refund requested + exception). See docs/PAYMENTS-RECONCILIATION.md. |
| `checkIntegrity` | every hour | Read-only: runs the invariants the tests check (no key sold twice, refunds add up, every key encrypted ...) and raises any violation as a critical exception; closes it when the check passes again (docs/OPERATIONS.md, "Integrity check"). |
| `alertOperators` | every 15 minutes | Emails `OPS_ALERT_EMAIL` once when a product falls to its low-stock level (also raised on Admin > Exceptions, closed automatically on restock) and emails `SUPPORT_ALERT_EMAIL` (else `OPS_ALERT_EMAIL`) once per new support ticket. It also flags **unsold licence keys approaching (or past) their supplier-confirmed expiry** once per key and warning period (`licence_expiring` exception and a digest email to `OPS_ALERT_EMAIL`; period set in Admin > Settings, default 30 days; only recorded dates count; see docs/ADMIN.md). No customer details or keys in these emails. It also watches the other five jobs: one that last started more than 5 times its interval ago (and has run before) is raised as a critical `job_stale` exception and emailed once; `checkIntegrity` watches `alertOperators` the same way, so no job is unwatched. |

More jobs (reconciliation, inventory report) are added to `src/server/jobs/index.ts` as they are built.

## Calling it

`JOBS_SECRET` is a shared secret of 32+ characters (see `.env.example`). Without one the endpoint answers **503**, never open. A wrong
or missing `Authorization` header answers **401**. The endpoint needs no cookie and no `Origin` header (a scheduler is not a browser).

| Response | Meaning |
|---|---|
| `200` `status: "succeeded"` | The run finished; `summary` holds counts. |
| `200` `status: "skipped"` | The same job is already running. Not an error. |
| `500` `status: "failed"` | The run failed and is recorded. Alert on any non-2xx. |
| `404` | Unknown job name. |

Examples (replace the host):

```sh
# crontab on any server (the cadence and minutes are those of src/server/jobs/schedule.ts and netlify/functions/jobs-*.mts)
*/5 * * * *              curl -fsS -X POST -H "Authorization: Bearer $JOBS_SECRET" https://shop.example.com/api/internal/jobs/sendEmails
3,13,23,33,43,53 * * * * curl -fsS -X POST -H "Authorization: Bearer $JOBS_SECRET" https://shop.example.com/api/internal/jobs/releaseExpiredReservations
7,17,27,37,47,57 * * * * curl -fsS -X POST -H "Authorization: Bearer $JOBS_SECRET" https://shop.example.com/api/internal/jobs/settleStalePayments
42 * * * *               curl -fsS -X POST -H "Authorization: Bearer $JOBS_SECRET" https://shop.example.com/api/internal/jobs/checkIntegrity
22 * * * *               curl -fsS -X POST -H "Authorization: Bearer $JOBS_SECRET" https://shop.example.com/api/internal/jobs/reconcilePayments
1,16,31,46 * * * *       curl -fsS -X POST -H "Authorization: Bearer $JOBS_SECRET" https://shop.example.com/api/internal/jobs/alertOperators
```

The intervals are the slowest that keep each job's business function (Netlify Free plan budget, docs/NETLIFY.md "Scheduling"); on a plan with credits to spare, `sendEmails` can run every 1 to 2 minutes and the two housekeeping jobs every 5. Change them in `src/server/jobs/schedule.ts`, the matching `netlify/functions/jobs-*.mts` literal and this table together: `schedule.test.ts` and `netlifyTrigger.test.ts` fail if they disagree, and fail if two jobs share a firing minute or an interval breaks a business bound.

Job names are case-sensitive and must match the registry in `src/server/jobs/index.ts` (`src/server/jobs/jobNamesDocs.test.ts` checks this
document against it). POST is the supported method. The route file also exports GET (for Vercel Cron, which can only send GET, with `CRON_SECRET` set to the
`JOBS_SECRET` value); it applies the same secret check. On a platform cron (Vercel, GitHub Actions `schedule`, a cloud scheduler) configure the same six requests. On Netlify the six schedules are Scheduled Functions that call this endpoint (docs/NETLIFY.md). Which host is used was an
open decision (D5/D7 in `MASTER_ROADMAP.md`); nothing here depends on it.

## Overlap protection

At most one run per job is in progress. A partial unique index (`JobRun_one_running_per_job`) lets a second trigger fail to insert; it is
answered `skipped`. A run that dies leaves a `running` row; once its lease (5 minutes) lapses the next trigger marks it failed and runs.
Jobs are also idempotent on their own (row locks, status checks), so the guard is a safety net, not the only defence.

## The email outbox

Business code never sends mail directly. It calls `enqueueEmail(tx, …)` **inside the same database transaction** as the change that
causes the mail, so the message exists if and only if that change committed. The `sendEmails` job then:

1. claims due messages with `FOR UPDATE SKIP LOCKED` and a 5-minute lease (two concurrent senders never take the same message),
2. hands each to the configured `MailTransport` with the outbox id as the provider message key,
3. marks it `sent` with the provider's message id, or on failure returns it to `pending` with exponential backoff
   (1, 2, 4 … minutes, capped at 6 h), and after 8 attempts marks it `dead` (kept, never dropped). A dead message is counted on Admin > Jobs and raised as an `email_dead` warning on Admin > Exceptions (template and order only, never the recipient or the provider error). "Send again" there (`POST /api/admin/email-outbox/<id>/retry`, `orders:manage`, confirm + reason, audited as `email.retry`) gives it ONE more attempt and closes the exception; if that attempt fails it is dead again with a new exception.

**Delivery guarantee.** A message is delivered once in normal operation. If a worker dies after the provider accepted a message but before it
was marked `sent`, the lease lapses and it is sent again; the outbox id is passed as an idempotency/message key so a provider that honours
one drops the duplicate. That is the only at-least-once window.

**No provider configured** (the default outside `next dev`): the job claims nothing, so messages are not counted as failed; they wait.
`next dev` uses an in-memory transport readable at `/api/dev/outbox`. A real provider is an adapter implementing `MailTransport`
(`src/server/mail/transport.ts`); none is chosen yet.

**Content rules.** An outbox body must never contain a licence key, a password or a login token (they would sit in the database in
clear text). The token emails (verification, reset, invitation) still use the direct `EmailSender` in `src/server/auth/email.ts`.

**No job delivers a licence.** `settleStalePayments` and `reconcilePayments` can mark a payment paid (and open or close exceptions), but they never select,
assign or deliver a key and never send "licence ready": the order waits in Admin > Orders for a person to select the key(s) and approve it
([CHECKOUT.md](CHECKOUT.md)). Regression tests: `src/server/jobs/lifecycle.integration.ts`, `src/server/services/paypal.integration.ts` ("SCHEDULED JOBS"),
`src/server/services/manualFulfilment.integration.ts` (static guard on which modules may assign keys).

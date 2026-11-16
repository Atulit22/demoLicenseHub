# External setup runbook (Stripe, Postmark, Neon, Netlify, backups, monitoring)

**Status: none of this has been executed.** It needs accounts and credentials only the business owner can supply. Every step below is an instruction, not a
result. Nothing in the repository has been deployed, and no real payment, email, database or hosting account has been used. Each section ends with the
check that proves it worked; do not tick a step until that check has actually been run against the real service.

Decisions already made (B1, B2, B6): **Stripe** for payments, **Postmark** for transactional email, **Netlify** hosting, **Neon** PostgreSQL.
Detail lives in [NETLIFY.md](NETLIFY.md) (deployment), [PAYMENTS-STRIPE.md](PAYMENTS-STRIPE.md) (Stripe), [OPERATIONS.md](OPERATIONS.md) (backups,
recovery, health), [JOBS.md](JOBS.md) (scheduled jobs), [CLIENT-HANDOVER.md](CLIENT-HANDOVER.md) (owner decisions and key custody).

Do the sections in this order. Use **Stripe test mode and a staging site first**; production only after staging acceptance (section 8).

## 0. Secrets: generate once, store in the host's secret store only

| Secret | How to make it | Rules |
|---|---|---|
| `ENCRYPTION_KEY` | 32 random bytes, base64: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` | **Back it up off-site before storing any real licence key** (password manager vault + a second sealed copy). Losing it makes every stored key unreadable; there is no recovery. Never reuse the development value. Never change it without a re-encryption plan. |
| `JOBS_SECRET` | 48+ random characters (same generator, longer) | Netlify scheduled functions send it as a bearer token to `/api/internal/jobs/<name>`. Without it the endpoint answers 503 (closed). |
| `PAYMENT_SECRET_KEY` | Stripe Dashboard > Developers > API keys (secret key, `sk_test_…` then later `sk_live_…`) | Test and live are separate; never mix them with the webhook secret of the other mode. |
| `PAYMENT_WEBHOOK_SECRET` | Created with the webhook endpoint (section 2), `whsec_…` | One per endpoint and per mode. |
| `SMTP_URL` | Postmark (section 3) | Contains the token. A host secret, never in a file. |
| `DATABASE_URL` | Neon (section 4) | Pooled connection string with TLS, using the restricted application role. |

Run `npm run deploy:check-env` against the target environment's variables before every deploy: it names anything missing or unsafe without printing values.

## 1. Business facts that must exist before real orders (owner supplies; nothing is invented)

Production checkout stays disabled until these are configured (the admin dashboard lists what is missing under *Admin > Configuration*):

* Seller identity: registered name, address, company registration and VAT number (Admin > Settings; printed on invoices).
* Lawyer-approved Terms of Sale, Privacy Policy, Withdrawal Policy and Refund Policy, and their versions (`src/lib/legal.ts` carries the wording the checkout shows; replace the placeholder text with the approved text and bump the versions).
* `TAX_RULES_JSON` signed off by a tax adviser (EU VAT, UAE tax, invoice content). The fixture rule for country `XX` is for tests only and must not be present in production.
* An approved retention policy before account deletion is built (B5). Financial and legally required records are never deleted.
* A monitored support mailbox (`SUPPORT_ALERT_EMAIL`) and an operations mailbox (`OPS_ALERT_EMAIL`, the fallback). Alerts never contain licence keys, passwords or customer secrets.

## 2. Stripe (test mode first)

1. Create or open the Stripe account in the **registered company's** name. Before live mode, confirm in writing with Stripe that selling software licences (digital goods resold from authorised suppliers) is accepted for this business (B1). Stripe may refuse or restrict; do not assume.
2. Developers > API keys: copy the **test** secret key to `PAYMENT_SECRET_KEY`; set `PAYMENT_PROVIDER=stripe`.
3. Developers > Webhooks > Add endpoint: `https://<staging-site>/api/payments/webhook/stripe`, **snapshot** payload, subscribed to the twelve events listed in [PAYMENTS-STRIPE.md](PAYMENTS-STRIPE.md). Copy its signing secret to `PAYMENT_WEBHOOK_SECRET`.
4. Run the end-to-end table in PAYMENTS-STRIPE.md (successful card `4242 4242 4242 4242`, declined `4000 0000 0000 0002`, 3-D Secure `4000 0025 0000 3155`, an expired checkout, a refund from Admin, a resent webhook that must be reported as a duplicate, a delayed webhook recovered by the stale-payment job).
5. **Proves it worked:** every row of that table passes against the real Stripe test account, and `/admin/provider-cases` and `/admin/exceptions` show nothing unexpected. What is verified today is the same logic against a signed-event fixture and the fake provider only; no real Stripe call has been made.
6. Live mode (production only): repeat 2–3 with live keys and a **separate** live endpoint, then make one real low-value purchase and refund it.

## 3. Postmark (transactional email)

1. Create a Postmark account and a **Server**; use the *Transactional* message stream (never the broadcast stream).
2. Add a **Sender Signature for the company's sending domain** (not a single address) and publish the DNS records Postmark gives: DKIM, the Return-Path CNAME, and SPF/DMARC on the domain. Wait until Postmark shows the domain verified.
3. Set `MAIL_FROM` to an address on that verified domain (for example `LicenseHub <orders@your-domain>`).
4. Set `SMTP_URL` to Postmark's SMTP endpoint using the Server API token as both user name and password: `smtp://<SERVER-TOKEN>:<SERVER-TOKEN>@smtp.postmarkapp.com:587` (STARTTLS). The token is a secret.
5. Trigger a registration verification email and an order confirmation on staging; open Postmark's Activity view and confirm delivery, DKIM pass, and that **no email contains a licence key** (order emails link to the account; keys are only ever revealed in the signed-in account).
6. **Proves it worked:** real messages delivered to a mailbox you control, with SPF/DKIM/DMARC passing in the headers. Today only the SMTP transport against a local SMTP sink and the outbox/retry logic are verified.

## 4. Neon PostgreSQL

1. Create a Neon project in an EU region (match your customers), PostgreSQL 17 or 18, a **production** branch and a separate **staging** branch.
2. Apply the restricted application role: run `prisma/roles.sql` as the owner (see NETLIFY.md section 10, steps B4–B6), then use the restricted login's **pooled** connection string (`-pooler` host, `sslmode=require`) as `DATABASE_URL`. The owner login is used only for migrations.
3. Migrate: `DATABASE_URL=<owner url> npm run db:migrate`, then `npm run db:status` must say up to date. Migrations in this release add `20261202000000_licence_expiry` (additive; rollback SQL is in the file).
4. Seed the reference catalogue once (`npm run db:seed`); **do not run `db:fixtures`, `db:seed-demo` or `db:reset-demo` against staging or production** (they create synthetic keys and a fixture administrator/customer).
5. Create the first super administrator with `npm run admin:create -- --email … --name "…" --role super_admin` against the target database, then sign in and enrol two-step verification (mandatory in production). Store the recovery codes offline.
6. **Proves it worked:** `/api/health` answers 200 with the database reachable; `npm run db:status` is clean; an ordinary application query as the restricted role succeeds and a forbidden statement (`UPDATE "AdminAuditLog" …`) fails with `42501`.

## 5. Netlify

Follow [NETLIFY.md](NETLIFY.md) end to end. In short: connect the repository, set the build command `npm run build`, add every variable from `.env.example` (section 0 above for the secrets), `NEXT_PUBLIC_SITE_URL=https://<exact site origin>`, `TRUSTED_PROXY_HOPS=1`, `COMMERCE_ENABLED=false` until section 8, `ADMIN_MFA_REQUIRED=true`. `netlify.toml` and `netlify/functions/jobs-*.mts` register the five scheduled jobs: `sendEmails` and `releaseExpiredReservations` every minute, `settleStalePayments` every 5 minutes, `alertOperators` (low stock, new support tickets, dead emails, stopped jobs) every 15 minutes, `checkIntegrity` hourly.

**Proves it worked** (all on the real deployed URL): security headers present (`curl -I`); `/admin` redirects to sign-in; a **product page answers 200 and an unknown slug answers 404** (this release added a database lookup in `src/proxy.ts`; it is unverified on Netlify: see the NETLIFY.md table); `/api/dev/outbox` answers 404; `POST /api/internal/jobs/sendEmails` with the wrong secret answers 401 and with the right one 200; `/admin/jobs` shows the scheduled runs arriving.

## 6. Backups and recovery (verify, do not assume)

1. Neon: enable point-in-time recovery with the longest retention the plan allows (7 days minimum), and note the restore-to-branch procedure.
2. Add the nightly encrypted logical backup kept **off** the database host and the monthly restore drill described in [OPERATIONS.md](OPERATIONS.md) (`pg_dump` / `pg_restore` need a PostgreSQL client installed on the machine that runs them; there was none on the development machine, so this has **not** been rehearsed).
3. Keep `ENCRYPTION_KEY` backed up separately from the database backups (OPERATIONS.md "Backups").
4. **Proves it worked:** a restore of last night's backup into a disposable database, `prisma migrate status` clean, row counts matching, and one stored key decrypted successfully with the backed-up `ENCRYPTION_KEY`. Record the date and who ran it. Until this has been done, recovery is **unverified**.

## 7. Monitoring and alerting

* External uptime monitor on `https://<site>/api/health` (1-minute interval) alerting the operations mailbox/phone. (Choose the tool; none is configured.)
* Netlify function logs and the application's structured log lines (`level`, `event`) retained and searchable; watch `request.origin_refused`, `licence.reveal_denied`, `payment.*` and `csp.violation`.
* The application already raises operations exceptions and emails `SUPPORT_ALERT_EMAIL`/`OPS_ALERT_EMAIL` for: low stock, new support tickets, dead emails, stopped jobs, payment and refund anomalies, integrity violations. **Proves it worked:** deliberately trip one on staging (for example set a product's low-stock threshold above its stock) and receive the email.
* Review `csp.violation` reports on staging, then change the Content-Security-Policy header from report-only to enforcing ([SECURITY-AUDIT.md](SECURITY-AUDIT.md)).

## 8. Staging acceptance, then production (each needs the owner's explicit go-ahead)

Staging: run the checklist in [STAGING-READINESS.md](STAGING-READINESS.md) and [PRODUCTION-GATE.md](PRODUCTION-GATE.md) with Stripe in test mode and `COMMERCE_ENABLED=true` on the staging site only. Production: no demo data, no fixtures, no synthetic keys, real authorised suppliers and genuine stock only (B7), live Stripe keys, a real purchase and refund smoke test, and `COMMERCE_ENABLED=true` last.

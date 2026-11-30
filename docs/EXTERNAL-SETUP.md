# External setup runbook (Stripe, Postmark, Neon, Netlify, backups, monitoring)

**Status (17 Nov 2026): none of Parts B, C or D has been executed.** They need accounts, credentials, approvals and permissions that only the business owner can give.
Every step below is an instruction, not a result. Nothing has been deployed; no real payment, email, database or hosting account has been used. Each step ends with the
check that proves it worked: do not tick a step until that check has been run against the real service.

How the work divides (each item appears in exactly one part):

| Part | What it is | Who unblocks it |
|---|---|---|
| **A. Done locally** | Everything that can be built and proven on a development machine | Nobody: finished (re-run commands below) |
| **B. Needs company accounts or credentials** | Stripe, Postmark, Neon, Netlify, DNS, monitoring, backup tooling | The business owner (sign-ups, payments, DNS) |
| **C. Needs client, legal or tax approval** | Seller identity, policies, VAT, retention, suppliers and stock, image rights, logo | The business owner, a lawyer, a tax adviser |
| **D. Needs the owner's explicit deployment permission** | Staging deploy, production deploy, switching commerce on, live payments, enforcing the CSP | The business owner, in writing, per step |

Decisions already made (B1, B2, B6): **Stripe** payments, **Postmark** email, **Netlify** hosting, **Neon** PostgreSQL.
Detail lives in [NETLIFY.md](NETLIFY.md), [PAYMENTS-STRIPE.md](PAYMENTS-STRIPE.md), [OPERATIONS.md](OPERATIONS.md), [JOBS.md](JOBS.md), [CLIENT-HANDOVER.md](CLIENT-HANDOVER.md),
[SECURITY-AUDIT.md](SECURITY-AUDIT.md). What is verified, unverified and blocked is in [COMPLETION-LEDGER.md](COMPLETION-LEDGER.md).

---

## Part A: done locally (how to re-run it)

All of this runs on a development machine against a **throw-away** PostgreSQL and the **fake** payment provider: no real credential is used. The browser suites need the setup
in [e2e/README.md](../e2e/README.md) (restart the dev server between suites on a small machine).

| Check | Command |
|---|---|
| Types, lint | `npm run typecheck`, `npm run lint` |
| Unit tests | `npm run catalogue:test` |
| Integration tests (real PostgreSQL, real handlers) | `npm run test:integration` |
| Production build | `npm run build` |
| Browser: checkout, features, accessibility, administration | `npm run e2e:warmup`, then `e2e:checkout`, `e2e:features`, `e2e:a11y`, `e2e:admin` |
| Authorization and CSRF over every API route (dev server) | `npm run security:sweep` |
| Production-mode security probes (`next start`, throw-away database) | `npm run security:probes` (header of `scripts/security-probes.mjs` says how to start the server) |
| Post-deploy smoke test, **read-only, safe against any site** | `npm run smoke -- https://<site> --product <live slug> --hidden <draft slug>` |

Also finished here: supplier-confirmed expiry (import, admin control, never sold, first reveal of an expired never-shown key blocked with support instructions, expiring-stock alerts with a
configurable period), real HTTP 404 for unknown product slugs (proxy lookup, fail-open), image rights approval, navigation editor, refunds/disputes/webhook idempotency against signed-event fixtures.

---

## Part B: needs company accounts or credentials

Do these in order. **Use Stripe test mode and a staging site first.** (Creating the accounts and the test-mode setup does not need deployment permission; deploying to staging does: Part D.)

### B0. Secrets: generate once, store in the host's secret store only

| Secret | How to make it | Rules |
|---|---|---|
| `ENCRYPTION_KEY` | 32 random bytes, base64: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` | **Back it up off-site before storing any real licence key** (a password-manager vault plus a second sealed copy). Losing it makes every stored key unreadable: there is no recovery. Never reuse the development value. Never change it without a re-encryption plan. |
| `JOBS_SECRET` | 48+ random characters (same generator, longer) | Netlify scheduled functions send it as a bearer token to `/api/internal/jobs/<name>`. Without it the endpoint answers 503 (closed). |
| `PAYMENT_SECRET_KEY` | Stripe Dashboard > Developers > API keys (`sk_test_…`, later `sk_live_…`) | Test and live are separate; never pair a key with the other mode's webhook secret. |
| `PAYMENT_WEBHOOK_SECRET` | Created with the webhook endpoint (B1), `whsec_…` | One per endpoint and per mode. |
| `SMTP_URL` | Postmark (B2) | Contains the token. A host secret, never in a file. |
| `DATABASE_URL` | Neon (B3) | Pooled connection string with TLS, restricted application role. |

Run `npm run deploy:check-env` with the target environment's variables before every deploy: it names anything missing or unsafe without printing values.

### B1. Stripe

1. Create or open the Stripe account in the **registered company's** name. Before live mode, get written confirmation from Stripe that selling software licences (digital goods resold from authorised suppliers) is accepted for this business (B1). Stripe may refuse or restrict; do not assume.
2. Developers > API keys: put the **test** secret key in `PAYMENT_SECRET_KEY`; set `PAYMENT_PROVIDER=stripe`.
3. Developers > Webhooks > Add endpoint: `https://<staging-site>/api/payments/webhook/stripe`, **snapshot** payload, subscribed to the twelve events listed in [PAYMENTS-STRIPE.md](PAYMENTS-STRIPE.md). Put its signing secret in `PAYMENT_WEBHOOK_SECRET`.
4. Run the end-to-end table in PAYMENTS-STRIPE.md against that endpoint: success card `4242 4242 4242 4242`, declined `4000 0000 0000 0002`, 3-D Secure `4000 0025 0000 3155`, an expired checkout, a refund from Admin, a resent webhook (must be reported as a duplicate), and a delayed webhook recovered by the stale-payment job.
5. **Proves it worked:** every row passes against the real Stripe test account, and Admin > Provider cases and > Exceptions show nothing unexpected. Today the same logic is verified only with signed-event fixtures and the fake provider.
6. Live mode is Part D.

### B2. Postmark (transactional email)

1. Create a Postmark account and a **Server**; use the *Transactional* message stream (never broadcast).
2. Add a **Sender Signature for the company's sending domain** and publish the DNS records Postmark gives (DKIM, the Return-Path CNAME) plus SPF and DMARC on the domain. Wait until Postmark shows the domain verified.
3. `MAIL_FROM` = an address on that domain (for example `LicenseHub <orders@your-domain>`).
4. `SMTP_URL=smtp://<SERVER-TOKEN>:<SERVER-TOKEN>@smtp.postmarkapp.com:587` (STARTTLS; the Server API token is both user name and password).
5. **Proves it worked:** a registration verification email and an order confirmation arrive at a mailbox you control, SPF/DKIM/DMARC pass in the headers, Postmark's Activity view shows delivery, and **no email contains a licence key**. Today only the SMTP transport against a local sink and the outbox/retry logic are verified.

### B3. Neon PostgreSQL

1. Create a Neon project in an EU region, PostgreSQL 17 or 18, a **production** branch and a separate **staging** branch.
2. Apply the restricted application role: run `prisma/roles.sql` as the owner (NETLIFY.md section 10, steps B4–B6); use the restricted login's **pooled** string (`-pooler` host, `sslmode=require`) as `DATABASE_URL`. The owner login is used only for migrations.
3. Migrate: `DATABASE_URL=<owner url> npm run db:migrate`; `npm run db:status` must say up to date. This release adds `20261202000000_licence_expiry` and `20261203000000_expiry_controls` (both additive; rollback SQL is in each file).
4. Seed the reference catalogue once (`npm run db:seed`). **Never run `db:fixtures`, `db:seed-demo` or `db:reset-demo` against staging or production** (they create synthetic keys and fixture accounts).
5. Create the first super administrator: `npm run admin:create -- --email … --name "…" --role super_admin` against the target database, then sign in and enrol two-step verification (mandatory in production). Store the recovery codes offline.
6. **Proves it worked:** `/api/health` answers 200; `db:status` is clean; an ordinary query as the restricted role succeeds and `UPDATE "AdminAuditLog" …` fails with `42501`.

### B4. Netlify

Follow [NETLIFY.md](NETLIFY.md) end to end: connect the repository, build command `npm run build`, every variable from `.env.example` (B0 for the secrets), `NEXT_PUBLIC_SITE_URL=https://<exact site origin>`, `TRUSTED_PROXY_HOPS=1`, `COMMERCE_ENABLED=false` until Part D, `ADMIN_MFA_REQUIRED=true`; the domain and HTTPS. `netlify.toml` and `netlify/functions/jobs-*.mts` register the five scheduled jobs: `sendEmails` and `releaseExpiredReservations` every minute, `settleStalePayments` every 5 minutes, `alertOperators` (low stock, expiring stock, new tickets, dead emails, stopped jobs) every 15 minutes, `checkIntegrity` hourly.

**Proves it worked** (on the deployed URL): `npm run smoke -- https://<site> --product <live slug> --hidden <draft slug>` passes, in particular **a live product answers 200 and hidden, unknown and malformed slugs answer a real 404** (the proxy database lookup is unverified on Netlify; NETLIFY.md has the investigation and fallbacks, and a 200 not-found page is not accepted); `POST /api/internal/jobs/sendEmails` with the right secret answers 200 and with a wrong one 401; `/admin/jobs` shows the scheduled runs arriving.

### B5. Backups and recovery

1. Neon: enable point-in-time recovery with the longest retention the plan allows (7 days minimum); write down the restore-to-branch procedure.
2. Install PostgreSQL client tools (`pg_dump`, `pg_restore`) on the machine that will run backups (none exist on the development machine). Add the nightly encrypted logical backup kept **off** the database host and the monthly restore drill in [OPERATIONS.md](OPERATIONS.md).
3. Keep `ENCRYPTION_KEY` backed up separately from the database backups.
4. **Proves it worked:** restore last night's backup into a disposable database, `prisma migrate status` clean, row counts match, and one stored key decrypts with the backed-up `ENCRYPTION_KEY`. Record the date and who ran it. **Until then recovery is unverified.**

### B6. Monitoring

* An external uptime monitor on `https://<site>/api/health` (1-minute interval) alerting the operations mailbox or phone. Choose the tool; none is configured.
* Netlify function logs and the application's structured log lines retained and searchable; watch `request.origin_refused`, `licence.reveal_denied`, `licence.reveal_blocked_expired`, `payment.*`, `csp.violation`.
* **Proves it worked:** deliberately trip an in-app alert on staging (raise a product's low-stock threshold above its stock, or record an expiry within the warning period on an unsold key) and receive the email at `OPS_ALERT_EMAIL`.

### B7. Human verification and edge protection (final audit S1, S3, S4)

* A human-verification challenge (Cloudflare Turnstile, hCaptcha or reCAPTCHA) on registration, sign-in after failures, forgot-password and admin sign-in, **verified server-side** inside the route. Needs a provider account and its site key and secret key. The in-code honeypot on registration is already done; it does not replace a challenge.
* A CDN/WAF with bot management and edge rate limits in front of the site, the origin reachable only through it, and `/admin` and `/api/admin` restricted at the edge (IP allow-list or Zero-Trust access). Needs the hosting decision and an account.
* **Proves it worked:** a scripted burst against `/api/auth/login` from one address is challenged or blocked at the edge before it reaches the application, and the origin address does not answer directly.

---

## Part C: needs client, legal or tax approval

Production checkout stays disabled until these exist (Admin > Configuration lists what is missing). **Nothing here has a safe default; nothing has been invented.**

| # | Needed | From | Where it goes |
|---|---|---|---|
| C1 | Registered seller identity: legal name, address, company registration number, VAT number (B3) | Owner | Admin > Settings (printed on invoices) |
| C2 | Approved Terms of Sale, Privacy Policy, Withdrawal Policy, Refund Policy, with versions (B4) | Lawyer | Replace the placeholder text in `src/lib/legal.ts` (`LEGAL` for checkout and `/terms`; `LEGAL_PAGES` for `/privacy` and `/refunds`, which say plainly that they are unpublished until text is supplied), bump the versions |
| C3 | Approved EU VAT / UAE tax rules and invoice requirements (B5) | Tax adviser | `TAX_RULES_JSON` (the fixture rule for country `XX` must not be present in production) |
| C4 | Data-retention policy; account deletion is intentionally not built until it exists. Financial and legally required records are never deleted | Owner + lawyer | Then a small build task |
| C5 | Authorised suppliers and signed agreements; genuine licence stock; real catalogue, prices and regions (B7) | Owner | Admin > Suppliers, Admin > Licences > Import. No synthetic key may exist in production |
| C6 | Documented usage permission and a named approver for every product image (D images rule) | Owner | Admin > Products > Images (rights record) |
| C7 | An official or properly licensed Microsoft logo file | Owner | `public/` assets |
| C8 | A monitored support mailbox and an operations mailbox | Owner | `SUPPORT_ALERT_EMAIL`, `OPS_ALERT_EMAIL` |
| C9 | Confirmation that the first-reveal-blocked rule and its wording ("we will look into a replacement or a refund") match the approved refund policy | Owner + lawyer | Adjust the message in `repositories/customerLicences.ts`/`handlers.ts` if the policy differs |
| C10 | The supplier's confirmed expiry dates (and the reference that confirms each) for any subscription-type stock | Supplier | Import columns `expires`, `expiry_ref` (docs/ADMIN.md). Nothing is ever estimated |

---

## Part D: needs your explicit deployment permission (written, one step at a time)

I will not do any of these without being told to, step by step.

1. **Deploy to staging** (Netlify branch deploy, Neon staging branch, Stripe **test** mode, `COMMERCE_ENABLED=true` on staging only). Then run [STAGING-READINESS.md](STAGING-READINESS.md) and [PRODUCTION-GATE.md](PRODUCTION-GATE.md), the Stripe table (B1), email (B2), `npm run smoke`, the browser suites' mobile checks against the staging URL, and review `csp.violation` reports.
2. **Switch the Content-Security-Policy from report-only to enforcing** once staging shows no unexpected reports ([SECURITY-AUDIT.md](SECURITY-AUDIT.md)).
3. **Deploy to production:** production Neon branch, live Stripe keys and a separate live webhook endpoint, the company's domain and HTTPS, `COMMERCE_ENABLED=true` last. No demo data, fixtures or synthetic keys.
4. **Production smoke tests:** `npm run smoke` on the live URL; one real low-value purchase and refund; the first import of genuine keys only after a backup and a restore test have been verified (PRODUCTION-GATE.md section 6).
5. **Run the first backup restore drill and the first monitoring alert test** on the production setup.

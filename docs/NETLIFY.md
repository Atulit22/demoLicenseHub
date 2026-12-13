# Deploying on Netlify

LicenseHub stays **one Next.js application on one origin**. On Netlify, Netlify's Next.js runtime (the OpenNext adapter, applied automatically at build) turns
it into serverless functions plus a CDN. Pages, `/api/*`, authentication cookies, the admin console and the Stripe webhook are all served from the one
site domain. There is no separate backend and no port to expose. Docker, a reverse proxy and a process manager are not used: Netlify provides TLS,
routing and restart-on-failure (every request gets a fresh or reused function instance).

Status: **configured and build-verified locally; not yet deployed or verified on Netlify.** Section 8 lists what only a real deploy can prove.

## 1. What was added

| File | Purpose |
|---|---|
| `netlify.toml` | Build command, build Node version (22, as in CI), functions directory. No plugin entry and no `publish` directory (the adapter is automatic and Netlify recommends not pinning it). |
| `netlify/functions/jobs-*.mts` | Six Scheduled Functions on staggered UTC crons: `sendEmails` every 5 minutes, `releaseExpiredReservations` and `settleStalePayments` every 10, `alertOperators` every 15, `checkIntegrity` (:42) and `reconcilePayments` (:22) hourly; the exact minutes are in docs/JOBS.md. |
| `src/server/jobs/netlifyTrigger.ts` | What each scheduled function runs: `POST https://<site>/api/internal/jobs/<name>` with `Authorization: Bearer $JOBS_SECRET`. Fails loudly on any non-2xx, refuses redirects and plain http. |
| `scripts/check-deploy-env.ts`, `src/server/deploy/envCheck.ts` | `npm run deploy:check-env`: validates the environment and prints only PASS, FAIL or WARNING (section 11). |
| `src/server/db/prisma.ts` | `poolSettings()`: a small per-instance connection pool on a serverless host (see section 4). Unchanged behaviour everywhere else. |

The job logic, authentication (`JOBS_SECRET`), overlap guard and `JobRun` record are the existing ones in `src/server/jobs` and
`/api/internal/jobs/[name]`. The scheduled function does not duplicate them: Netlify's 30-second scheduled-function limit and the need for the app's
database, mail and payment configuration are why it calls the app instead of running the job in place.

## 2. Netlify compatibility (checked against Netlify's docs, 2026-11-10)

Supported by the runtime: App Router, SSR, ISR, React Server Components, Server Actions, streaming, Route Handlers, Turbopack builds, **Cache Components**
(`cacheComponents: true` in `next.config.ts`), and Next.js 13.5+ (this app uses 16.4.3). Partial prefetching is not named in the feature table; the build
passes, but verify it on a deploy preview (section 8).

Limits that matter here:

| Limit | Effect on LicenseHub |
|---|---|
| Synchronous functions (every page render and API route): **60 s, not configurable** | The jobs and the webhook finish in well under this. A job that exceeds it is cut off; jobs are idempotent and the lease expires after 5 minutes. |
| Scheduled functions: **30 s**, production deploys only, UTC, no payload | The trigger gives up after 25 s and reports a failure; the job itself continues in the app function. Deploy previews and branch deploys never run the schedule. |
| Edge-runtime SSR runs in the function region | Not used by this app. |
| Netlify evaluates `headers`/redirects after middleware | `src/proxy.ts` (admin gate, one legacy redirect) and `next.config.ts` headers both exist. Verify the response headers on a deploy (section 8). |
| Node.js middleware cannot use `fs` or C++ addons | `src/proxy.ts` uses neither. It queries the database once per product page (indexed lookup, `repositories/productSlugExists.ts`) so an unknown product slug answers a real HTTP 404; Prisma 7 with `@prisma/adapter-pg` is pure JavaScript. Netlify does not document `proxy.ts` or 404 handling, so this is **unverified on Netlify**: see "Unknown product slugs and a genuine HTTP 404" below for the investigation, the `npm run smoke` check to run after the first deploy, and the fallbacks. A 200 not-found page is not an accepted outcome. |
| Dev-only code (`embedded-postgres`, `@electric-sql/pglite`) | devDependencies, used only by `npm run db:dev` and tests; not part of the runtime bundle. `/api/dev/*` answers 404 in production. |

### Unknown product slugs and a genuine HTTP 404 (investigated 17 Nov 2026)

**The problem.** The product page streams from inside `<Suspense>` (Cache Components). Next.js documents that a response which has started streaming keeps its `200` status, so
`notFound()` inside the page can only render a not-found page with status 200 (a "soft 404"). A branded not-found page with 200 is **not accepted** for this project.
Next.js's own documented remedy ("Status codes" in the loading.js docs, and the `notFound` docs) is to decide *before* the response body streams, in Proxy.

**What Netlify documents** (docs.netlify.com, Next.js overview, read 17 Nov 2026): Next.js Middleware has "full support", implemented through Netlify Edge Functions, with two stated
limitations for **Node.js middleware**: C++ addons and the filesystem are not supported; headers and redirects are evaluated *after* middleware; Cache Components has "full support";
the runtime "actively maintain[s] the adapter to support all Next.js versions starting from 13.5". **The page does not name `proxy.ts` (the Next 16 name for middleware), does not name
Next.js 16, and says nothing about 404 status codes.** Searching for Netlify-specific statements about `notFound()` under Cache Components found only old forum threads and a runtime
commit; nothing authoritative. So the combination is **neither confirmed nor refuted by Netlify's documentation**.

**What is implemented.** `src/proxy.ts` asks `productSlugExists` (one indexed query, `src/server/repositories/productSlugExists.ts`, same visibility rule as the catalogue) for every
`/products/<slug>`; an unknown, hidden (draft, pending review, discontinued) or malformed slug is rewritten to a route that does not exist, so the site's branded not-found page is served
with a real **404** and `noindex`. A retired slug (alias) of a visible product counts as existing because the page redirects it. Prisma 7 with `@prisma/adapter-pg` is pure JavaScript (no C++
addon, no filesystem), which is what the Netlify limitation requires. The check **fails open**: if the database cannot be reached the request carries on to the page, so a database fault never
turns a real product into a 404 (it then falls back to the soft 404, never to an outage).

**Verified locally:** a production build served by `next start`: every product in the seeded catalogue answered the expected status over HTTP (visible 200, hidden 404); unknown and
malformed slugs answered 404; a database outage did not break requests. Tests: `productSlugExists.integration.ts` (the check and the page agree on every seeded slug, hidden products,
aliases, malformed and oversize slugs), `productPath.test.ts`, the administration browser suite (a draft answers 404, a live product 200, unknown and malformed 404) and `npm run smoke`.

**NOT verified on Netlify.** After the first deploy run, from any machine:
```
npm run smoke -- https://<site> --product <a live product slug> --hidden <a draft product slug>
```
It must report the live product as 200 and the hidden, unknown and malformed slugs as 404, and the security headers present. If the unknown slug answers 200 there, Netlify is not running the
proxy lookup (or cannot reach the database from it). **Platform limitation and fallbacks, in order:** (1) check the Netlify function logs for a proxy error and that `DATABASE_URL` is set for the
*Functions* scope; (2) if Netlify's Node middleware cannot open a database connection, the alternative that stays on the same architecture is to move the lookup behind an internal route handler
(`GET /api/internal/product-exists`) that the proxy calls with `fetch` (one extra function invocation per product page); (3) only if neither works is a 200 not-found page left, and that must
be accepted explicitly by the owner: do not ship it silently.

No feature of this app was found to be unsupported. That is a documentation finding, not a deployment test.

## 3. Same origin

Everything is relative to the site domain. `NEXT_PUBLIC_SITE_URL` **must equal the public domain exactly** (e.g. `https://www.example.com`, no trailing path):

* the CSRF guard compares every state-changing request's `Origin` header to it (a mismatch is `origin_not_allowed`: every login and POST fails);
* secure cookies are decided from it;
* the scheduled functions and `sitemap.xml` use it.

Netlify builds Next.js `NEXT_PUBLIC_*` values into the bundle, so **changing it requires a new deploy**, not just a changed variable.
Use one canonical domain, set Netlify's "primary domain", and redirect the `*.netlify.app` address to it (or disable it) so users and Stripe never
use a second origin.

## 4. PostgreSQL on serverless

Each function instance is its own sandbox with its own connection pool, so total connections = instances x pool size. Use the database provider's
**pooled** connection string (PgBouncer or the provider's equivalent, in transaction mode) for `DATABASE_URL`, plus the provider's TLS requirement
(for example `?sslmode=verify-full`).

* On Netlify (detected through the `NETLIFY` / `AWS_LAMBDA_FUNCTION_NAME` variables) the app opens at most **3** connections per instance and closes idle
  ones after 10 s. Override with `DATABASE_POOL_MAX` (1 to 50).
* The code uses ordinary transactions and `FOR UPDATE` / `FOR UPDATE SKIP LOCKED` row locks (inside one transaction each). These work through a
  transaction-mode pooler. It uses no advisory locks, `LISTEN/NOTIFY` or session-level `SET`, which transaction-mode pooling would break (searched).
* Run **`npm run db:migrate` (`prisma migrate deploy`) against the direct (non-pooled) connection**, from your machine or CI, not from the Netlify
  build. Migrations are not run by the build, and the build needs no database.
* Netlify's function region should be near the database (**Cloud compute > Functions > Region**).

## 5. Stripe webhook

Endpoint: `https://<your-domain>/api/payments/webhook/stripe`. It is a normal Route Handler that verifies Stripe's signature over the raw body; no
body parsing is configured that would alter it. Netlify's runtime passes the body through unchanged. After the first deploy:

1. Create (or update) the webhook endpoint in Stripe with the production domain and the events listed in `docs/PAYMENTS-STRIPE.md`.
2. Copy its `whsec_...` signing secret into `PAYMENT_WEBHOOK_SECRET`.
3. Send a test event from Stripe and confirm a `200` in Stripe's delivery log (section 8).
4. A missed webhook is repaired by the `settleStalePayments` job, so confirm that schedule runs.

## 6. Environment variables (Netlify dashboard)

Set under **Site configuration > Environment variables**. Give secrets the **Functions** (runtime) scope; values in `netlify.toml` are build-time only
and secrets must never be placed there.

| Variable | Required | Notes |
|---|---|---|
| `NEXT_PUBLIC_SITE_URL` | yes | Exact public https origin. Also scope **Builds** (it is built into the bundle). |
| `DATABASE_URL` | yes | Pooled connection string with TLS. |
| `ENCRYPTION_KEY` | yes | 32 random bytes, base64. **Losing or changing it makes stored licence keys unreadable.** Keep an offline copy. |
| `COMMERCE_ENABLED` | yes to sell | Exactly `true`. |
| `PAYMENT_PROVIDER` | yes to sell | `stripe`. `fake` is refused in production. |
| `PAYMENT_SECRET_KEY` | yes to sell | `sk_live_...` or restricted `rk_...`. |
| `PAYMENT_WEBHOOK_SECRET` | yes to sell | `whsec_...` of the production endpoint. |
| `JOBS_SECRET` | yes | 32+ characters; the scheduled functions send it. Without it the job endpoint answers 503 and the trigger fails. |
| `TRUSTED_PROXY_HOPS` | yes | `1` (Netlify's edge is the one proxy). Confirm on a deploy (section 8): too low locks customers out, too high lets callers forge their rate-limit bucket. |
| `TAX_RULES_JSON`, `SMTP_URL`, `MAIL_FROM`, `OPS_ALERT_EMAIL`, `ADMIN_MFA_REQUIRED`, `REFUND_REVEALED_KEYS`, `RATE_LIMITS`, `PAYMENT_HOLD_MINUTES`, fraud caps | as in `.env.example` | Business decisions, unchanged. |
| `DATABASE_POOL_MAX` | optional | Per-instance pool size (default 3 on Netlify). |
| `AWS_LAMBDA_JS_RUNTIME` | optional | Only to pin the function Node version (default follows the build's Node 22). |

## 7. Manual actions before and after the first deploy

1. Create the Netlify site from the repository (build command and functions directory come from `netlify.toml`). Do not add the Next.js plugin by hand.
2. Add the environment variables in section 6, with the Functions scope for secrets.
3. Provision the managed PostgreSQL, and run `npm run db:migrate` against its **direct** URL. Create the first admin with `npm run admin:create` against it
   (see `docs/PRODUCTION-GATE.md`); do not run dev fixtures against production.
4. Add the custom domain, enable HTTPS, set it as the primary domain, and make sure `NEXT_PUBLIC_SITE_URL` is that domain **before** the production build.
5. Set the Functions region close to the database.
6. Configure the Stripe webhook (section 5).
7. Scheduled functions only run on **published production deploys**: after the first production deploy, open **Logs > Functions** and confirm the six
   `jobs-*` functions appear and run; use "Run now" once each. Then check **Admin > System > Jobs** shows each job's last run.
8. Check the credits (section "Scheduling" below): the Free plan has 300 credits a month with a hard limit that also pays for deploys and bandwidth. After the
   first week read **Usage** and compare it with the estimate; do not leave the site on Free unattended until you have. Schedules are no faster than every 5 minutes, so
   the unconfirmed one-minute minimum no longer matters.
9. Add a failure alert (Netlify log drain or notification) on function errors; a failing trigger is thrown, not swallowed.
10. `checkIntegrity` (read-only integrity invariants, `docs/JOBS.md`) runs hourly at minute 0 UTC. A violation is raised as a critical exception on Admin > Exceptions, so watch that page: a green function run only means the check ran.

## 8. What is verified and what is not

Verified locally (see the final report of the change): typecheck, lint, unit tests including `netlifyTrigger.test.ts`, the PostgreSQL integration suite,
`npm run build` with no database.

**Not verified until a Netlify deploy** (do these on a deploy preview or the first production deploy before calling it ready):

* the Netlify build succeeds with Netlify's Node 22 and the Next.js adapter, with `cacheComponents` and `partialPrefetching`;
* `GET /api/health` returns `200` with `"database":true` through the pooled connection string, and no `too many connections` under load;
* security headers (`next.config.ts`) and the `/admin` redirect (`src/proxy.ts`) appear on the live site;
* login, admin login (with two-step verification) and a checkout complete on the production origin with secure cookies;
* a Stripe test event reaches the webhook with a valid signature and is processed once;
* the six scheduled functions run, authenticate and record `JobRun` rows;
* the client IP seen by the rate limiter is the visitor's, with `TRUSTED_PROXY_HOPS=1`.

## 9. Rollback

Netlify keeps every deploy: publish a previous deploy from **Deploys** to roll back instantly. Database migrations are not rolled back by that; follow
`docs/OPERATIONS.md` for restores.

## 10. First deployment runbook (Stripe test mode)

Order matters: the domain must be fixed before the first build, the Stripe webhook needs the domain, and a Netlify function reads its environment variables
at **deploy** time, so every variable change needs a new deploy. Prefer a **separate staging Netlify site and database** for the test purchase: test orders
and synthetic keys must not sit in the production database (`docs/PRODUCTION-GATE.md` section 6: real keys only after backups, escrow and a restore test).
Nobody should paste a secret into chat, a ticket, a commit or this repository. Generate secrets on your own machine and put them straight into the
password manager and the dashboard.

**Hard prerequisites for a test purchase:** SMTP credentials (ordering requires a verified customer email, and production has no development outbox),
a `TAX_RULES_JSON` supplied by the owner or accountant, and one sellable product with synthetic keys created in the admin console.

### A. Repository
1. Review and commit `netlify.toml`, `netlify/`, `src/server/jobs/netlifyTrigger*.ts`, `src/server/db/prisma.ts`, `src/server/architecture.test.ts`, `docs/` and `.env.example`, then
   push `main` (it is also ahead of `origin` by earlier commits). Netlify builds what is pushed.

### B. Managed PostgreSQL (any provider with a pooled endpoint and TLS)
1. Create the database in the region nearest the Netlify function region. PostgreSQL 14+ works; the tests ran on 18.
2. Note the **direct** and the **pooled** (transaction-mode) connection strings of the owner/migrator role.
3. From your machine, apply migrations with the direct string: `$env:DATABASE_URL="<direct migrator url>"; npm run db:migrate`, then `npm run db:status` (must say up to date).
4. Apply the runtime-role script with the same owner: `npx prisma db execute --file prisma/roles.sql` (with `DATABASE_URL` set to the direct owner URL in that shell; verified on PostgreSQL 18, idempotent). `psql -f` also works but is not installed on a default Windows machine. Re-run after **every** migration. Create the login with SQL, not the provider's console (a console-created role can inherit provider superuser rights; on Neon only SQL-created roles stay restricted).
5. As the database administrator create the runtime login with a password from your password manager:
   `CREATE ROLE licensehub_app_login LOGIN PASSWORD '<secret>' IN ROLE licensehub_app;`
6. Build the **pooled** string for `licensehub_app_login` (with `sslmode=verify-full` or the provider's equivalent). This is Netlify's `DATABASE_URL`. The migrator URL stays on your machine/CI.
7. Load the reference catalogue: `npm run db:seed` (with the direct URL in `DATABASE_URL`). Create the first administrator: `npm run admin:create -- --email <you> --name <name> --role super_admin` (interactive password).

### C. Netlify
1. Create the site from the GitHub repo (`Atulit22/demoLicenseHub`, branch `main`). Build settings come from `netlify.toml`; leave the plugin and publish directory empty.
2. Fix the domain: a custom domain (preferred) or the site's `*.netlify.app` name. Set it as primary and enable HTTPS.
3. Add environment variables (Site configuration > Environment variables). Mark secrets "contains secret values". Scopes: all of Builds, Functions, Runtime.

   | Variable | Value / source |
   |---|---|
   | `NEXT_PUBLIC_SITE_URL` | exact `https://` origin from step 2 |
   | `DATABASE_URL` | pooled runtime string (B6) |
   | `ENCRYPTION_KEY` | `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`; store offline too |
   | `JOBS_SECRET` | `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"` |
   | `TRUSTED_PROXY_HOPS` | `1` |
   | `PAYMENT_PROVIDER` | `stripe` |
   | `PAYMENT_SECRET_KEY` | Stripe **test** secret key (`sk_test_...`) from section D |
   | `PAYMENT_WEBHOOK_SECRET` | `whsec_...` from section D (added after the endpoint exists) |
   | `TAX_RULES_JSON` | from the owner/accountant (a clearly labelled test rule is acceptable only on staging) |
   | `SMTP_URL`, `MAIL_FROM` | from the mail provider, sender on a verified domain |
   | `OPS_ALERT_EMAIL` | an address you read |
   | `COMMERCE_ENABLED` | leave **unset** for deploy 1; set `true` for deploy 2 |

4. Set Functions region (Cloud compute > Functions > Region) next to the database.
5. Trigger deploy 1 (commerce still off). Expect a green build.

### D. Stripe (test mode toggle on)
1. Developers > API keys: copy the test secret key into the Netlify variable above (a restricted `rk_test_` key with Checkout Sessions write/read and Refunds write also works).
2. Developers > Webhooks > Add endpoint: URL `https://<domain>/api/payments/webhook/stripe`, API version as offered, these twelve events:
   `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`,
   `refund.created`, `refund.updated`, `refund.failed`, `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`,
   `charge.dispute.funds_withdrawn`, `charge.dispute.funds_reinstated`.
3. Reveal the endpoint's signing secret and put it in `PAYMENT_WEBHOOK_SECRET`.

### E. Verify deploy 1 (commerce off)
`GET /api/health` is 200 with `database:true`; response headers and `/admin` redirect as in section 8; the six `jobs-*` functions appear under Logs > Functions, "Run now" each,
and Admin > System > Jobs shows six runs; Admin > Configuration shows no unexpected "Missing" on database, site address, encryption, scheduler.

### F. Create the test product (admin console, super administrator, after enrolling two-step sign-in)
Supplier (own stock, attest the agreement) > a commercial product with price and tax class > own-stock mapping > availability > activate > import synthetic licence
keys (strings that say `TEST`, never a real key) at Admin > Licences > Import.

### G. Deploy 2 and the test purchase
1. Set `COMMERCE_ENABLED=true`, redeploy. Admin > Configuration must show **Stripe, test mode**.
2. Register a customer, verify the email link, buy with card `4242 4242 4242 4242`, any future date and CVC.
3. Check: Stripe shows `checkout.session.completed` delivered with `200`; Admin > Orders shows paid and fulfilled; the customer's account reveals the key; the invoice and "licence ready" email arrive.
4. Refund from Admin > Orders (full), check Stripe's refund and the `refund.*` webhooks, the order status and the key's state. Resend a webhook from Stripe: it must be reported as a duplicate.
5. Optional failure paths: declined card `4000 0000 0000 0002`, abandoned checkout, 3-D Secure `4000 0027 6000 3184`.

## 11. Validating the environment (`npm run deploy:check-env`)

A read-only check of the variables a deployment needs. Every output line is **PASS**, **FAIL** or **WARNING** plus a variable *name* and fixed wording: no
value, no fragment of a value, no host name, no user name and no secret length is printed (a test feeds sentinel values through every check and searches
the output). It never changes a variable or a file, never calls the network or the database, and never switches `COMMERCE_ENABLED` on: it only reports it.

```
npm run deploy:check-env -- --mode staging    --site-url https://staging.<your-domain> --values-file <path>
npm run deploy:check-env -- --mode production --site-url https://www.<your-domain>     --values-file <path>
```

* `--mode` is required. **staging**: Stripe must be a *test* key; a live key is a FAIL. **production**: a live key passes, a test key is a WARNING
  (right for the rehearsal, wrong for launch); missing TLS, the superuser database role, or administrator two-step verification switched off are FAILs
  (in staging they are WARNINGs).
* `--site-url` (optional but recommended): the address Netlify actually serves. `NEXT_PUBLIC_SITE_URL` must equal it, or every login and POST fails.
* `--values-file` (optional): read the values from this file **only** (your shell environment is then ignored). Without it the current process
  environment is read. Node itself claims `--env-file`, which is why the option has another name.

**How to run it without leaving secrets around.** Netlify has no "download all variables" that hides values, so: copy the values from your password manager into a
temporary file **outside the repository** (for example in your temp folder; a file inside the project is refused unless its name starts with `.env`, which git
ignores), run the check, then delete the file. Never paste the file or the output's inputs into chat; the output itself is safe to share.

### What it checks

| Check | PASS when | FAIL / WARNING |
|---|---|---|
| `NEXT_PUBLIC_SITE_URL` | bare `https://` origin, no path, no trailing slash, not local, equals `--site-url` | FAIL otherwise; WARNING for `*.netlify.app` in production mode, or if it differs from Netlify's own `URL` |
| `DATABASE_URL` | `postgresql://` with user, password and a remote host; `sslmode=verify-full` (`require` is also accepted); a pooled-looking endpoint (`pooler`/`pgbouncer` host, port 6543/6432, `pgbouncer=true`); user `licensehub_app_login` | FAIL: wrong scheme, local host, placeholder, no TLS (production), superuser `postgres` (production). WARNING: pooled not recognisable (confirm in the provider), other role name |
| `ENCRYPTION_KEY` | standard base64 that decodes to exactly 32 bytes, with real variety | FAIL otherwise |
| `JOBS_SECRET` | 32+ characters, no whitespace, not a placeholder | FAIL otherwise (the app itself answers 503 below 32) |
| Secrets | no two of `ENCRYPTION_KEY`, `JOBS_SECRET`, `PAYMENT_SECRET_KEY`, `PAYMENT_WEBHOOK_SECRET` are equal; no `NEXT_PUBLIC_*` variable has a secret-like name | FAIL otherwise |
| `TRUSTED_PROXY_HOPS` | set, whole number 1 to 10, ideally `1` on Netlify | FAIL if unset or invalid; WARNING if not 1 |
| `PAYMENT_PROVIDER` | `stripe` | FAIL for `fake` or anything else |
| `PAYMENT_SECRET_KEY` | `sk_/rk_` + `test`/`live` + 16+ characters, matching the mode | FAIL: other prefix, too short, placeholder, live key in staging |
| `PAYMENT_WEBHOOK_SECRET` | `whsec_` + 16+ characters | FAIL otherwise |
| `TAX_RULES_JSON`, `SMTP_URL`, `MAIL_FROM`, `PAYMENT_HOLD_MINUTES`, `OPS_ALERT_EMAIL`, `ADMIN_MFA_REQUIRED`, `RATE_LIMITS`, `DATABASE_POOL_MAX` | valid when set | missing payment, tax or email variables are WARNING while commerce is off and **FAIL once `COMMERCE_ENABLED` is `true`** |

Exit code: 0 with no FAIL, 1 with at least one FAIL, 2 for bad usage. A WARNING never fails the command; read each one.

### What a PASS does not prove

It checks shape, not truth. It cannot know that the database accepts the credentials, that the host is really a pooler, that the Stripe key belongs to
the right account, that the webhook secret belongs to the endpoint of *this* domain, that the tax rates are right, or that the mail domain is verified.
Those are proven only by the deploy checks in section 8 and the runbook in section 10 (health, Admin > Configuration, a Stripe test event, a test email).

### When to run it

1. Before deploy 1: `--mode staging` (commerce unset). Expect WARNINGs for the not-yet-set Stripe, tax and mail variables, and no FAIL.
2. After the Stripe endpoint exists and before deploy 2 (`COMMERCE_ENABLED=true`): run it with the final values. Every payment, tax and mail line must now
   be PASS (a FAIL here means the app would refuse ordering). Only then set `COMMERCE_ENABLED=true` yourself in Netlify.
3. Before any production launch: `--mode production` with the live values.

## Scheduling

**Decision (provisional, 2026-12-13): stay on the Netlify Free plan with the schedules below.** Nothing was bought and no external scheduler was created. Whether a paid plan is needed is decided from real usage after the first deploy (APPROVAL REQUIRED to spend anything).

### What Netlify states (official pages read 2026-12-13)

Scheduled functions: all plans; UTC cron; run only on **published production deploys** (not previews or branch deploys); 30-second execution limit; no payload; cannot be called by URL ("Run now" in the dashboard is for testing); the page states **no** minimum interval and **no** retry behaviour. Credits (credit-based plans): Free = 300 a month with a **hard limit and no recharge**; a production deploy 15; bandwidth 20 per GB; web requests 2 per 10,000; **functions compute (serverless, scheduled and background functions) 10 per GB-hour**; server compute 3 per GB-hour; default function memory 1 GB; the lowest paid plan (Personal) includes 1,000 credits, with optional auto-recharge of 500 credits for $5 (its price is on netlify.com/pricing, not read). Not stated on those pages: how duration is rounded, whether a scheduled invocation counts as a web request, and whether the Next.js runtime's route handlers are "functions compute" or "server compute". The estimates below take the **functions** rate (the dearer) and count one web request per tick.

### What each job needs (the cadence is in `src/server/jobs/schedule.ts`)

| Job | Interval | Why this is enough | Never loosen past |
|---|---|---|---|
| `sendEmails` | 5 min | A receipt, "licence ready" or support notice waits at most 5 minutes. Token emails (verification, reset, invitation) are sent directly, not through the outbox. Retry backoff (1, 2, 4 ... minutes) is rounded up to the next run. | 5 min |
| `releaseExpiredReservations` | 10 min | Housekeeping only: the next buyer takes a lapsed hold inside the reservation query itself (`repositories/reservations.ts`), a payment is refused once its hold has gone, and a paid order is never touched. The cost of lateness is stock shown as held and an unpaid order shown as pending for up to 10 minutes longer. | half the shortest hold, 15 min |
| `settleStalePayments` | 10 min | Safety net for a missed webhook or a closed tab: it only looks at payments older than the hold plus 10 minutes, so it already acts late by design. A payment that arrives after its hold took the late-capture path (refund requested, no licence). It never assigns or delivers a key. | 15 min |
| `reconcilePayments` | 60 min | Read-only comparison with Stripe/PayPal over the last 7 days. | 60 min |
| `checkIntegrity` | 60 min | Read-only invariants; any violation is a critical exception. | 60 min |
| `alertOperators` | 15 min | Low-stock and new-ticket emails to the operators, and the stale-job watchdog. | 30 min |

The stale-job alarm fires after 5 times a job's interval without a start (25 minutes for `sendEmails`, 50 for the two 10-minute jobs), so a stopped scheduler is raised on Admin > Exceptions and emailed within that time. The minutes are staggered (`sendEmails` on multiples of 5, the rest at distinct offsets) so no two jobs start in the same minute: simultaneous cold starts would compete for the serverless connection pool (3 connections per instance).

### Safety properties (what is tested, and where)

| Property | Evidence |
|---|---|
| Authentication | Bearer `JOBS_SECRET`, compared timing-safely against a hash; 503 when no secret is configured (never open); 401 on a wrong or missing one; the trigger refuses redirects and any non-https origin (`jobs.integration.ts` "refuses callers without the secret", `netlifyTrigger.test.ts`). `GET` is accepted with the same secret (for Vercel Cron) and is unused on Netlify. |
| Duplicate and concurrent runs | One `running` row per job (partial unique index): a second trigger is answered `skipped` and is a success; a dead run's lease lapses after 5 to 15 minutes and is taken over; two simultaneous triggers through the endpoint run once (`jobs.integration.ts`). Each job is also idempotent by itself (row locks, status checks, dedupe keys). |
| Retries | Netlify documents none, and none is needed: every job is idempotent and the next tick repeats the work. The email outbox has its own backoff and dead-letter handling. |
| Failure visibility | A failed trigger throws, so it appears in Logs > Functions; a failed run is a `JobRun` row on Admin > System > Jobs; a stopped job raises `job_stale` (exception plus email); `checkIntegrity` watches `alertOperators`. A function-error notification must still be configured in Netlify (step 9). |
| Cadence cannot drift | `schedule.test.ts` and `netlifyTrigger.test.ts`: each cron literal equals `schedule.ts`; no two jobs share a firing minute; every interval stays within the bounds above; the registry text and the watchdog read the same numbers. |
| UTC | All crons are UTC and no job's business rule depends on the clock hour; the hold and grace periods are durations. |

### Usage estimate: measured versus assumed

**Measured** (`npm run jobs:measure`, embedded PostgreSQL on the development machine, empty queue, 30 runs each): SQL statements per run and local wall time. This says nothing about Netlify or a remote database.

| Job | SQL statements per run | Local median |
|---|---|---|
| `sendEmails` | 9 | 2.8 ms |
| `releaseExpiredReservations` | 7 | 2.7 ms |
| `settleStalePayments` | 4 | 1.5 ms |
| `reconcilePayments` | 4 | 2.1 ms |
| `checkIntegrity` | 34 | 10.4 ms |
| `alertOperators` | 19 | 6.0 ms |

**Counted** (arithmetic, 30-day month): the old schedule (1, 1, 5, 60, 60, 15 minutes) made 99,360 ticks, so 198,720 function runs; the new one makes 8,640 + 4,320 + 4,320 + 720 + 720 + 2,880 = **21,600 ticks, 43,200 function runs** (78% fewer). Each tick is two runs: the scheduled function, which waits for the whole HTTP call, and the app's job route.

**Assumed, not measured** (`python scripts/jobs-usage-estimate.py`): 1 GB memory; 50 ms of route overhead plus the measured statements at a database round trip of 10, 30 or 80 ms (a managed database is not on this machine); the scheduled function adds 150 ms; a cold start adds about 1.5 s to the route and 0.3 s to the scheduled function. Two cold-start models bracket the unknown:

| Credits per month, jobs only | RTT 10 ms | RTT 30 ms | RTT 80 ms |
|---|---|---|---|
| Old schedule, warm (only hourly jobs cold) | 147 | 237 | 461 |
| **New schedule, warm** | **44** | **67** | **125** |
| Old schedule, pessimistic (every job at 5+ minutes cold) | 253 | 342 | 567 |
| New schedule, pessimistic | 229 | 252 | 309 |

(Regenerate with `python scripts/jobs-usage-estimate.py` after any change to the schedule or the assumptions.) Reading them: with the new schedule the jobs take about 15% to 40% of the 300 credits if instances stay warm and the database is close, and 75% to all of it if every run is a cold start. In the pessimistic case the schedule barely helps, because cold-start time, not the number of runs, is what costs; only the first week's real usage can tell which case holds. **Free is therefore not safe to leave unattended**: a production deploy costs 15 credits (the budget allows about ten), each GB of bandwidth costs 20 (the storefront's images and pages share the same 300), and reaching the hard limit would stop the site, not only the jobs.

### Recommended path (no spending without approval)

1. After the first production deploy, read **Usage** for one week. The real numbers replace the assumptions above; Admin > System > Jobs shows each run's duration for the app's side.
2. If projected usage stays under about 60% of 300 including bandwidth, stay on Free. If not, pick one of: Personal plan (1,000 credits, price on netlify.com/pricing, **APPROVAL REQUIRED**), or an external scheduler calling the same endpoints (`docs/JOBS.md` crontab) with the Netlify scheduled functions deleted (**APPROVAL REQUIRED** for any paid service; free tiers exist, terms unverified). The external option needs no code change and removes the double function run per tick.
3. Whatever is chosen, keep the secret only in the host's and the scheduler's secret stores, https only, one secret per environment.

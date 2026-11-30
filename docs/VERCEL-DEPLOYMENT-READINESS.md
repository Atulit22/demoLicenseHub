# Vercel deployment readiness (Tresbizz demo)

Status: **preparation only.** Nothing here has been done. No deployment, database migration, seed, scheduler or production setting was
changed while writing this document. Each item names who must do it. Items marked **[verify]** are recommendations from general
platform knowledge, not facts checked against this repository; confirm them in the Vercel / Neon / GitHub dashboards before relying on them.

Scope: a **demo / staging** site on Vercel Hobby with a dedicated Neon PostgreSQL database and Stripe **test mode**. Not a production launch.

---

## 1. The current deployment blocker (not a code problem)

Vercel refused commit `6e045b8` with: "the commit author did not have contributing access to the project... The Hobby Plan does not
support collaboration for private repositories."

- `6e045b8` was authored and committed by `Prateek Kumar <55660805+KrShivay@users.noreply.github.com>`. It only adds
  `docs/LICENCE-FRAUD-PAYMENT-GUIDE.md`. It is a legitimate contribution and **stays exactly as it is**.
- On Hobby, a private-repo deployment is accepted only when the commit is attributed to the Vercel account owner.
- The new commits on top of it are authored by `Atulit <atulitsrivastava27@gmail.com>`. That should satisfy the check for the new head commit.
  **This is not guaranteed.** Whether Vercel also inspects earlier commits in the same push can only be learned by pushing. Do not assume it.

If Vercel still blocks, in order of preference (none rewrites history, none makes the repo public):

1. **Vercel CLI as the project owner** (`vercel` / `vercel --prod` from the owner's machine, logged in as the owner). Deploys the local checkout, so no Git author check applies.
2. **Deploy Hook** or a manual **Redeploy** of a commit that is already owner-authored, from the owner's dashboard.
3. **Vercel Pro** only if you genuinely need other people's commits to deploy automatically.

Longer term: contributors push to a branch or fork, you review and merge (or cherry-pick with `-x`, which keeps the original author) so the
head commit is yours.

---

## 2. Hosting setup (owner action in the Vercel dashboard)

| Setting | Value | Source |
|---|---|---|
| Framework preset | Next.js | repo is Next.js 16.4.6 |
| Build command | `npm run build` (= `next build`) | `package.json` |
| Install command | default (`npm install`; the `postinstall` script runs `prisma generate`, which needs no database) | `package.json` |
| Node.js version | **22.x** (project docs require 22.18+). `package.json` has **no `engines` field**, so set it in Project Settings. | `docs/NETLIFY.md`, verified: no `engines` |
| Output | default (do not set a publish directory) | |
| Git integration | `Atulit22/demoLicenseHub`, branch `main` | |
| `vercel.json` | **none exists; none is added by this task.** The repo ships `netlify.toml` and `netlify/functions/*`, which Vercel ignores. | verified |

The build does **not** run migrations (`build` is only `next build`), so deploying cannot change a database by itself. Verified:
no migrate/seed in the build script or `netlify.toml`; `prisma migrate deploy` appears only in CI against throw-away containers.

Verification after a deployment (owner action): open the deployment, then run the read-only smoke test from any machine:

```sh
npm run smoke -- https://<your-site> --product <slug of a live product> [--hidden <slug of a draft product>]
```

It exits 0 only if every check passed. A check it cannot run is reported SKIP, not PASS.

**Known risk to check on the first deploy [verify]:** `src/lib/publisherLogos.ts` discovers logos by reading `public/publishers/` from the
filesystem at runtime. On a serverless host `public/` is served from the CDN and may not exist in the function's filesystem. The function catches the error and
returns no logos, so the failure mode is "brand strip shows names instead of the five wordmarks", not a crash. If that happens on a dynamically rendered page, the
fix is a small code change (build the list at build time); it is not done here.

---

## 3. PostgreSQL (dedicated Neon demo database; owner action)

Rules that matter more than the hosting choice:

- Use a **dedicated database whose name contains `demo`**, never one that holds real data. `db:seed-demo` refuses anything else.
- Never reuse a production database, a production `ENCRYPTION_KEY`, or production Stripe keys for the demo.
- Backups: Neon offers point-in-time restore and branching on its plans **[verify retention on your plan]**. Before the first migration, create a Neon branch or
  note the restore point. The expiry migration is additive and has manual rollback SQL in its header
  (`prisma/migrations/20261203000000_expiry_controls/migration.sql`); it is rollback-able only while no `reveal_blocked_expired` rows exist.

### Migrations (do **not** run until you approve)

Verified script: `npm run db:migrate` = `prisma migrate deploy` (applies pending migrations only; it never resets). `npm run db:status` = `prisma migrate status` (read-only).

```sh
# from a trusted machine, with DATABASE_URL pointing at the DEMO database only
npm run db:status      # read-only: shows what is pending (expect 20261203000000_expiry_controls)
npm run db:migrate     # applies it
```

Neon note **[verify]**: use Neon's **direct** (non-pooled) connection string for `prisma migrate deploy`; use the pooled string for the running app only if you
also set `DATABASE_POOL_MAX` conservatively. `prisma.config.ts` reads a single `DATABASE_URL`, so run migrations with the direct URL in your shell and keep the
pooled one in Vercel.

### Demo seed (do **not** run until you approve)

Verified script: `npm run db:seed-demo` (`scripts/seed-demo.ts`, full procedure in `docs/DEMO.md`). Its guards run before any connection: the database name must contain
"demo" and be typed back; `NODE_ENV=production`, a Stripe **live** key, or the fake payment provider on a non-local site are refused; a remote database needs
`--allow-remote`; `ENCRYPTION_KEY` must already be set (never generated or printed); the customer email must be on a reserved domain (`example.*`, `.test`, `.invalid`).

```sh
npm run db:seed-demo -- --database <neon-demo-db-name> --admin-email <you@...> --allow-remote --dry-run   # look first
npm run db:seed-demo -- --database <neon-demo-db-name> --admin-email <you@...> --allow-remote
```

It prints generated passwords **once**; store them in a password manager. All licence keys and the customer are synthetic. `npm run db:reset-demo` removes only demo data
and refuses if real data exists. Do **not** use `db:dev`, `db:reset` or `db:fixtures` against Neon (they are for the local embedded database).

---

## 4. Environment variables (Vercel > Settings > Environment Variables; owner action)

Names are taken from `.env.example`. **Do not paste values into chat, commits or docs.**

| Variable | Demo value / rule |
|---|---|
| `DATABASE_URL` | Neon **demo** database. Required. |
| `DATABASE_POOL_MAX` | Optional; keep small on serverless **[verify]**. |
| `NEXT_PUBLIC_SITE_URL` | **Exactly** the origin people will open, `https://...`, no trailing slash, no path. `NEXT_PUBLIC_*` values are inlined **at build time**, so set it **before** the build and redeploy after any change. Preview URLs differ per deployment **[verify]**; set this for the Production environment to the stable demo domain. |
| `ENCRYPTION_KEY` | 32 random bytes, base64, **generated fresh for the demo**: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. Never share with production; losing it makes stored demo keys unreadable. The seed must use the same value. |
| `COMMERCE_ENABLED` | Leave `false` until the demo is intentionally tested. |
| `PAYMENT_PROVIDER`, `PAYMENT_SECRET_KEY`, `PAYMENT_WEBHOOK_SECRET` | Stripe **test** secret key (`sk_test_...`) and the signing secret of the **test-mode** webhook endpoint. Never a live key. |
| `TAX_RULES_JSON` | A demo rule you choose. **Do not copy the local `.env.local` placeholder (a 0% rule marked "LOCAL DEV ONLY") to a hosted environment.** Required to open ordering. |
| `SMTP_URL`, `MAIL_FROM` | A real sender on a verified domain, or leave unset while commerce is off. Demo mail must only go to reserved-domain or your own addresses. |
| `OPS_ALERT_EMAIL`, `SUPPORT_ALERT_EMAIL` | Up to 5 comma-separated addresses; yours. |
| `JOBS_SECRET` | 32+ characters: `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`. Empty means the jobs endpoint answers 503 and no job runs. |
| `CRON_SECRET` | Only if you use Vercel Cron; must equal `JOBS_SECRET` (see section 6). |
| `ADMIN_MFA_REQUIRED` | Leave empty. In production it is **always** required; `false` is ignored and logged. |
| `TRUSTED_PROXY_HOPS` | Rate limiting trusts this many proxies on the right of `X-Forwarded-For`. `docs/NETLIFY.md` uses 1; **confirm for Vercel [verify]** (too low locks customers out, too high lets callers forge a bucket). |
| `ROBOTS_BLOCK_AI_CRAWLERS` | Optional `true`; a robots.txt request only, not enforcement. |
| `RATE_LIMITS`, `PAYMENT_HOLD_MINUTES`, `REFUND_REVEALED_KEYS`, fraud caps | Defaults are fine for a demo; see `.env.example`. |

Check a configuration without starting the site (verified script; it prints PASS/FAIL/WARNING and variable names only, never values, and writes nothing):

```sh
npm run deploy:check-env -- --mode staging --site-url https://<your-site> --values-file <path outside the repo>
```

Put the values file outside the repository (or name it `.env*`, which is git-ignored) and delete it afterwards. Exit code 1 means at least one FAIL.

---

## 5. Payments (Stripe test mode)

1. Stripe dashboard in **Test mode**; copy the **test** secret key to `PAYMENT_SECRET_KEY`.
2. Webhooks > Add endpoint: `https://<your-site>/api/payments/webhook/stripe` (path verified in `src/app/api/payments/webhook/[provider]/route.ts` and `docs/PAYMENTS-STRIPE.md`),
   with the events listed in `docs/PAYMENTS-STRIPE.md`; copy that endpoint's signing secret to `PAYMENT_WEBHOOK_SECRET`.
3. Keep `COMMERCE_ENABLED=false` until steps 1-2 and the migration/seed are done; then enable it for the demo and test with Stripe test cards only.
4. The demo must not take real money and must not present synthetic keys as customer-ready goods. The seed uses synthetic keys only.
5. PayPal is not part of this deployment; it is not integrated yet.

---

## 6. Background jobs (the main Hobby-plan gap)

Verified in `docs/JOBS.md`: jobs are triggered by `POST /api/internal/jobs/<name>` with `Authorization: Bearer <JOBS_SECRET>`.

| Job | Intended schedule | Why it matters for a demo |
|---|---|---|
| `sendEmails` | every minute | order, reset and invite emails sit in an outbox until this runs |
| `releaseExpiredReservations` | every minute | unpaid orders and held keys are released |
| `settleStalePayments` | every 5 minutes | reconciles payments the webhook missed |
| `checkIntegrity` | hourly | read-only invariant check |
| `alertOperators` | every 15 minutes | low-stock and expiring-stock emails |

**Vercel Hobby cron runs at most once per day [verify current limits].** The Netlify scheduled functions in `netlify/functions/` do **not** run on Vercel.
A deployed site with no scheduler still works, but emails are never sent and reservations never expire.

| Option | Cost | Frequency | Trade-offs |
|---|---|---|---|
| **GitHub Actions `schedule`** (curl the endpoint) | free minutes on private repos are limited **[verify]** | cron minimum is 5 minutes and runs can be delayed | Fits `settleStalePayments`, `checkIntegrity`, `alertOperators`. Poor for `sendEmails`. Secret lives in GitHub Actions secrets. Scheduled workflows can be paused on inactive repos. |
| **External cron service** (for example cron-job.org or a cloud scheduler) | free tiers exist **[verify]** | down to 1 minute | Best fit for the two every-minute jobs on Hobby. Adds a third party that holds the job secret. |
| **Vercel Pro cron** | paid | per-minute **[verify]** | Simplest and keeps everything in one place. Requires `vercel.json` (not added here) and `CRON_SECRET` = `JOBS_SECRET`; the route also accepts GET for this reason. |
| **Daily Hobby cron only** | free | once a day | Not adequate for email delivery; acceptable only if no one needs mail in the demo. |

Recommendation for a Hobby demo: an external 1-minute cron for `sendEmails` and `releaseExpiredReservations`, GitHub Actions or the same service for the rest. Move to Pro if the demo becomes a
long-lived staging site. **Nothing has been created; adding a scheduler needs your separate approval.**

Keeping the job secret safe:

- Send it only in the `Authorization: Bearer` header, **never** in a URL or query string (URLs are logged).
- Store it only in Vercel env vars and the scheduler's secret store; never in the repo, workflow YAML text, or chat.
- Use HTTPS only; one secret per environment; rotate by changing `JOBS_SECRET` in Vercel and the scheduler, then redeploying.
- A wrong or missing secret is refused (the smoke test checks this); 503 means `JOBS_SECRET` is not configured.
- Alert on any non-2xx response from a job call.

---

## 7. Security checklist for the hosted demo

- **MFA**: always required in production. The first administrator must enrol an authenticator at first sign-in. Plan for this before you hand the demo to anyone.
- **Admin bootstrap**: there is no public admin sign-up. Administrators are created only by an operator with database access: `npm run admin:create -- --email ... --name ... --role super_admin`
  (shows the target host/name, never the credentials; password typed with echo off). The demo seed also creates one super administrator and prints its password once.
- **CSRF / cross-site**: same-origin checks on mutations and refusal of `Sec-Fetch-Site: cross-site` requests are active; `NEXT_PUBLIC_SITE_URL` must match the real origin or legitimate requests can be refused.
- **RBAC and audit**: every admin endpoint declares a permission; admin sign-in, sign-out, failed sign-in and every change are written to an append-only audit log.
- **Cookies**: `Secure` is on in production and whenever the site URL is `https`.
- **Encryption**: licence keys are encrypted at rest with `ENCRYPTION_KEY`; keep it only in Vercel and your password manager.
- **Security tests**: `npm run security:sweep` and `npm run security:probes` need a **local** server on a throw-away database and refuse any non-local `BASE`. They are not for Vercel.
  Use `npm run smoke` against the hosted site instead.

---

## 8. Not done, and what needs your decision

| Item | Status |
|---|---|
| Push of the six local commits | waiting for your explicit approval |
| Vercel deployment | not performed |
| Check whether Vercel accepts the new head commit | after the push |
| Neon database creation, `db:migrate`, `db:seed-demo` | not performed |
| Vercel env vars and Node version | not set |
| Scheduler | none created; `vercel.json` not added |
| Logo rendering on serverless (section 2) | to be verified on first deploy |

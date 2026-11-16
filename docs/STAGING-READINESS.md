# Staging readiness (2026-11-10)

Companion reports: [SECURITY-AUDIT.md](SECURITY-AUDIT.md), [LOAD-TEST.md](LOAD-TEST.md), [NETLIFY.md](NETLIFY.md) (deployment runbook),
[PROJECT_CURRENT_STATE.md](PROJECT_CURRENT_STATE.md), [NEXT_DEVELOPMENT_PHASES.md](NEXT_DEVELOPMENT_PHASES.md).

> **Update 2026-11-11.** Section 1 below is a historical record: the work it describes was committed and pushed (`0f8becf`, `b3cf536`; `main` equals `origin/main`), and
> nothing has been deployed. The pre-deployment verification run of 2026-11-11 is in [PRE_DEPLOYMENT_COMPLETION_REPORT.md](PRE_DEPLOYMENT_COMPLETION_REPORT.md);
> the demo environment is in [DEMO.md](DEMO.md); owner decisions are in [CLIENT-HANDOVER.md](CLIENT-HANDOVER.md).

**Nothing in this phase was committed, pushed or deployed** (historical statement; see the update above).

## 1. Repository reconciliation

`main` is **10 commits ahead** of `origin/main` (`fadbc65` … `d85c5e5`, the previous phase's reviewed work). The working tree holds two
independent sets of uncommitted changes:

**A. Netlify deployment work** (written outside this phase; reviewed here, not modified except one word in `docs/JOBS.md`):
`netlify.toml`; `netlify/functions/jobs-{send-emails,release-expired-reservations,settle-stale-payments,check-integrity}.mts`;
`src/server/jobs/netlifyTrigger.ts` + `.test.ts`; `src/server/db/prisma.ts` (`poolSettings`: 3 connections per serverless instance, idle 10 s,
`DATABASE_POOL_MAX` override); `src/server/architecture.test.ts` (platform variables exempted); `src/server/deploy/envCheck.ts` + `.test.ts`,
`scripts/check-deploy-env.ts`, `package.json` (`deploy:check-env`); `docs/NETLIFY.md`; lines in `.env.example`, `README.md`, `docs/JOBS.md`,
`docs/OPERATIONS.md`.

Review result: coherent and compatible. All **four** registered jobs have a scheduled function on the documented schedule (minute, minute,
5 minutes, hourly) and a unit test enforces the match. The trigger refuses plain http and redirects (the bearer secret cannot leak), times out
at 25 s inside Netlify's 30 s limit, and throws on failure. Typecheck, lint and its unit tests pass. Corrected: `docs/JOBS.md` said "three
schedules" on Netlify (now four); `docs/OPERATIONS.md` listed three jobs (now four).

**B. This phase** (security, load test, CI): see section 4 for the file list.

`h origin main` (the stray pager file noted earlier) was already deleted before this phase began; its contents had been identified earlier as
`git show --stat` output, so nothing of value was lost. It could not be re-inspected.

Suggested commit grouping (for whoever commits): (1) Netlify deployment work (set A); (2) report-only CSP + report endpoint + capped body
reader + webhook limit; (3) proxy diagnosis panel; (4) customer data export; (5) K2 load test + `testing/pools.ts`; (6) CI browser and load jobs
+ e2e driver flags; (7) documentation.

## 2. Validation of the working tree (both sets together)

| Check | Result |
|---|---|
| `npm run typecheck` | pass (0 errors) |
| `npm run lint` | pass (0 warnings) |
| `npm run catalogue:test` (unit) | **419 / 419** (includes set A's trigger and env-check tests) |
| `npm run test:integration` | **601 / 601**, 0 skipped (embedded PostgreSQL 18) |
| `npm run build` | pass, 154 pages (built with `NEXT_PUBLIC_SITE_URL=https://lh-staging.example.test`) |
| `e2e:checkout` / `e2e:features` | **124 / 124** (0 skipped) and **29 / 29**, replaying the CI job's steps locally (Edge, `E2E_MIN_CHECKS`, `E2E_BROWSER_ARGS`) |
| K2 load test | PASS in 3 consecutive runs (LOAD-TEST.md) |
| Production-build admin MFA + headers | 21 / 21 (SECURITY-AUDIT.md) |
| CSP on the production build | 0 reports from 9 public pages; positive control 2 / 2 |

## 3. Business decisions still required

Unchanged from `NEXT_DEVELOPMENT_PHASES.md` (decision register): **B1** payment provider + written resale acceptance; **B2** email provider and
domain; **B3** seller identity; **B4** legal texts; **B5** tax and data retention (blocks account deletion); **B6** hosting (Netlify work exists;
plan and region still to choose); **B7** suppliers, prices, real stock; **B8** refunds of revealed keys; **B9** fraud caps; **B10** launch scope;
**B11** breached-password option (requirements in SECURITY-AUDIT.md); **D-07** bundle delivery; **D-08** currencies; **D-09** access during a
dispute; **D-10** subscription expiry; **D-11** replacement window; **D-12** support alert recipient. New from this phase: **D-13** when to
switch the CSP from report-only to enforcing (recommendation: after two weeks of staging with no unexplained reports).

## 4. CI verification

Jobs in `.github/workflows/ci.yml`: `checks`, `integration`, `build` (existing), **`browser`** and **`load`** (new).

* `browser`: PostgreSQL 18 service with database `licensehub_e2e_throwaway`; `db:migrate`, `db:seed`, `db:fixtures`; `next dev --webpack`;
  Google Chrome with `--no-sandbox` (CI only, via `E2E_BROWSER_ARGS`); fake payment provider; `ENCRYPTION_KEY` generated per run; no repository
  secret. Fails if fewer than 124 / 29 checks ran (`E2E_MIN_CHECKS`; `e2e/features.mjs` now honours it too). Uploads `e2e-fail.png` and the
  server log on failure.
* `load`: runs `src/server/load/k2.load.ts` against a PostgreSQL service (`TEST_DATABASE_URL`).

**What is verified:** the workflow file parses (5 jobs); the exact step sequence was replayed locally and passed. **What is NOT verified:** a
run on GitHub's runners. In particular, Chrome on `ubuntu-latest` and the `--no-sandbox` need are expected but unproven until the first
push. If the job fails there, read the uploaded artifact before changing anything.

## 5. Netlify deployment checklist (do not start until section 6's blockers you accept are cleared)

The runbook is `docs/NETLIFY.md` §10. In order:

- [x] Both change sets committed and pushed to `main` (0f8becf, 2026-11-11); repository cleanup done (`.gitignore` fixed, stray shell-artifact files removed). Still to do: see the first CI run go green.
- [ ] Choose the Netlify plan (per-minute scheduled functions, invocation volume) and the function region next to the database.
- [ ] Managed PostgreSQL with a **pooled** (transaction-mode) endpoint and TLS; `npm run db:migrate` on the **direct** URL; `prisma/roles.sql`;
      create `licensehub_app_login`; seed; create the first administrator.
- [ ] Netlify site, custom domain as primary, HTTPS; `NEXT_PUBLIC_SITE_URL` equal to it **before** the first build.
- [ ] Environment variables (`docs/NETLIFY.md` §6), secrets with the Functions scope; `npm run deploy:check-env` locally against the same
      values shows no FAIL.
- [ ] Deploy 1 with commerce off: `/api/health` 200 with database; security headers and CSP report-only present; `/admin` redirect; the four
      `jobs-*` functions run (Admin > System > Jobs shows four runs).
- [ ] Admin > Configuration: "Client address seen by rate limiting" shows **matches** (otherwise fix `TRUSTED_PROXY_HOPS`).
- [ ] Administrator two-step enrolment and sign-in over real HTTPS.
- [ ] Stripe test mode webhook with the 12 events; Deploy 2 with `COMMERCE_ENABLED=true` on **staging only**; test purchase, refund, webhook
      replay, declined card, 3-D Secure (§10 G).
- [ ] Watch `csp.violation` log lines for the signed-in pages and checkout.
- [ ] Repeat the K2 scenario A over HTTP against staging.
- [ ] Backup and restore drill, including revealing a key from the restored database with the production `ENCRYPTION_KEY`.

## 6. Production blockers

Technical work is no longer the critical path. Before real customer payments: **B1, B2, B3, B4, B5, B7** settled and entered; staging run of
section 5 completed; `prisma/roles.sql` applied; restore drill done; CSP observed on staging; first CI run green; owner sign-off with
`docs/PRODUCTION-COMMERCE-CHECKLIST.md`.

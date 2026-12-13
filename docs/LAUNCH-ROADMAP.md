# LicenseHub: launch roadmap (single source of truth)

Verified on 2026-11-10 against the working tree (including the uncommitted changes). Where this file disagrees with an older document, this file
and the code win. Older planning documents are kept as history and carry a "superseded" banner.

> **Update 2026-11-11 (pre-deployment verification).** Counts in section 1 were re-run and are superseded by [PRE_DEPLOYMENT_COMPLETION_REPORT.md](PRE_DEPLOYMENT_COMPLETION_REPORT.md). Since then: a secure demo seed/reset ([DEMO.md](DEMO.md)),
> wire-level SMTP tests, a migration-drift and dependency-audit step in CI (not yet run on GitHub), and [CLIENT-HANDOVER.md](CLIENT-HANDOVER.md) (decisions B1-B11 split into owner decisions and professional advice). `origin/main` equals local `main` at `b3cf536` plus the uncommitted work listed in that report; remote CI has still not been observed.

> **Update 2026-12-11 (manual fulfilment, verification).** Requirement confirmed by the owner: the team reviews orders and chooses/approves licence keys; payment confirmation
> must never deliver a licence. The code previously delivered automatically on payment (Stripe included); it is now **always manual** for both providers
> (no automatic mode exists; `FULFILMENT_MODE` was removed, [CHECKOUT.md](CHECKOUT.md)): paid orders wait in Admin > Orders until staff explicitly select the key(s) and approve; approval without a selection is refused; staff, keys and time are recorded and audited as `order.fulfil`.
> Provider resale acceptance is an open owner action for **each** provider: [PAYMENT-PROVIDER-ACCEPTANCE.md](PAYMENT-PROVIDER-ACCEPTANCE.md). T10/T11 have a preflight and a run log
> ([PAYMENTS-TEST-RUNS.md](PAYMENTS-TEST-RUNS.md)) but are **NOT RUN**: no test credentials exist yet.
>
> **Update 2026-12-10 (payment providers).** The owner decided that **both Stripe and PayPal** are required (B1 decided). PayPal Checkout (Orders v2 + JS SDK) is
> implemented on the same order, payment, inventory and refund architecture as Stripe: server-side order creation and capture, capture only while the keys are still held,
> signed webhooks, partial and full refunds, duplicate-capture/refund/webhook protection, provider transaction ids, an hourly reconciliation job, and admin
> visibility per provider. See [PAYMENTS-PAYPAL.md](PAYMENTS-PAYPAL.md) and [PAYMENTS-RECONCILIATION.md](PAYMENTS-RECONCILIATION.md). Verified against stubbed provider APIs only:
> **no real Stripe test-mode or PayPal sandbox run has happened yet** (T10, T11). Nothing has been deployed; production payment changes wait for the owner's approval.

## 1. Verified state

| Check | Result | Notes |
|---|---|---|
| `npm run typecheck` | pass | |
| `npm run lint` | pass | |
| `npm run catalogue:test` (unit) | 393 / 393 | |
| `npm run test:integration` | 579 / 579, 0 failed, 0 skipped, exited on its own | 40 files, each on its own throw-away embedded PostgreSQL |
| Migration drift | none | All 26 migrations applied to an empty database, then `prisma migrate diff` against `prisma/schema.prisma`: empty |
| `npm run build` | pass | no `DATABASE_URL` needed |
| `npm run e2e:checkout` | 124 / 124 | Edge, `next dev --webpack`, throw-away database, fake provider |
| `npm run e2e:features` | 29 / 29 | same environment |
| `npm audit --omit=dev` | 0 vulnerabilities | |

**What these results do not show:** a real Stripe account, real email delivery, the production build serving the journey (the fake provider is refused
in production by design), administrator two-step sign-in in a browser, accessibility, desktop browsers other than Edge, or load beyond the small races in
the integration tests. CI has never been seen running these results (`.github/workflows/ci.yml` exists; there is no browser job).

Corrections to earlier audit documents: the Windows test-teardown hang is already worked around in `src/server/testing/testdb.ts` (`io_method=sync`); SMTP
delivery (`src/server/mail/smtp.ts`) and a Stripe adapter (`src/server/commerce/providers/stripe.ts`) exist in code; coupons, support tickets, refund
requests, invoices, sales reports and licence reports exist. All remain unproven against real services.

## 2. Technical work (no business decision needed), in recommended order

| # | Item | Why / tradeoff | Size |
|---|---|---|---|
| T1 | ~~Commit the pending work in reviewed groups, then see CI go green on a remote.~~ **Committed and pushed** (`origin/main` = `58396b3` on 2026-11-10). Still open: confirm the GitHub Actions run on that commit is green (not checked from here). | Unverified CI result. | S |
| T2 | **Least-privilege database role** (SQL script plus a documented migration role vs runtime role split). | Today the audit log is append-only by trigger only; a superuser or the table owner can still `TRUNCATE` or `ALTER` it. Runtime role gets `SELECT/INSERT/UPDATE/DELETE` on the tables it needs, no `TRUNCATE`/`ALTER`, and no `DELETE` on `AdminAuditLog`. Tradeoff: migrations must run as a different role, so deployment changes. Verified by an integration test that connects as the runtime role. | M |
| T3 | **Breached-password check** (`src/server/auth/policy.ts` notes it is not done). | k-anonymity lookup against a breach-password service sends a 5-character hash prefix to a third party, which needs your approval (privacy). It must fail open with a log line if the service is down, so sign-up never breaks. Alternative with no third party: a bundled list of the most common passwords (weaker, offline). | S |
| T4 | **Content-Security-Policy.** | The store uses Cache Components and partial prerendering. A per-request nonce forces dynamic rendering on every page and weakens that static shell. Options: (a) nonce CSP, strongest, costs caching; (b) CSP without `unsafe-eval` and with hash or `strict-dynamic` allowances for Next's inline scripts; (c) report-only first. Recommended: ship (c) report-only on a staging host, read the reports, then enforce. Whether a nonce is compatible with this project's Next 16 setup is an assumption to test, not a finding. | M |
| T5 | **Concurrent-buyer load test (K2).** | Smaller races already pass (`coupons`, `orders`, `licences`, `carts` integration files). K2 adds the 200 buyers / 50 keys case with independent invariant checks, per `CODEX_EXECUTION_ROADMAP.md`. Cheap to run, finds real problems; no business input. | M |
| T6 | **Browser job in CI** (move the e2e runner used for this report into `scripts/`), plus accessibility and mobile checks beyond the 390 px overflow check. | Catches regressions the integration tests cannot. Edge or Chrome must be available on the CI image. | M |
| T7 | **Data export and deletion for customers.** | Needed by most privacy regimes; what to retain (orders, invoices) is a legal decision, see B5. The mechanics can be built now. | M |
| T8 | **Monitoring and alerting wiring** (error log alert, `/api/health` uptime check, job-heartbeat alert on `Admin > Jobs`). | Needs the host (B6) to wire, but the in-app parts can be prepared. | S |
| T9 | **Staging environment parity check.** | Run the whole journey on a production build with Stripe test mode, PayPal sandbox and real SMTP. Blocked by B2 for email; payments need T10 and T11 first. | M |
| T10 | **Stripe test-mode run** with the owner's test keys: success, failed card, cancelled checkout, webhook replay (Dashboard "Resend"), partial and full refund, reconciliation job, and a check that existing Stripe orders still refund after PayPal was added. | Code paths are covered by stubbed tests; a real account proves signatures, payload shapes and the dashboard settings. Needs test keys in the local environment only. | S |
| T11 | **PayPal sandbox run** with the owner's sandbox app and webhook (checklist in `docs/PAYMENTS-PAYPAL.md`): approve and capture, declined funding, cancel, duplicate webhook resend, partial and full refund, dashboard refund, dispute, stale-payment job, reconciliation. | The adapter is written against PayPal's documented Orders v2 / webhook APIs but has not talked to PayPal. Needs `PAYPAL_*` sandbox variables in the local environment only. No real money. | M |

## 3. Business decisions and external access I need from you

| # | Decision | Needed before |
|---|---|---|
| B1 | ~~Payment provider~~ **Decided 2026-12-10: Stripe and PayPal.** Still needed: Stripe test keys and PayPal sandbox credentials (supplied by the owner through the local environment, never in chat or the repo), and written acceptance of reselling software licences from **each** provider before going live (what counts, and what does not: `docs/PAYMENT-PROVIDER-ACCEPTANCE.md`; sandbox success never resolves it). | T10, T11; any live payment |
| B2 | **Email provider and sending domain** (SPF, DKIM, DMARC), SMTP credentials. | any real customer or admin email, including password reset and admin invitations |
| B3 | **Seller identity:** legal name, address, registration and VAT numbers, support contact. Entered under Admin > Settings. | launch |
| B4 | **Approved Terms of Sale, privacy notice, withdrawal and refund policy** from counsel. `src/lib/legal.ts` is still placeholder (`placeholder-terms-v0`). | launch |
| B5 | **Tax advice:** countries, rates, B2C/B2B, invoice and credit-note rules; then `TAX_RULES_JSON` and a tax class on each variant. Data-retention rules for T7. | launch |
| B6 | **Hosting and operations:** host, scheduler for `/api/internal/jobs/*`, proxy count (`TRUSTED_PROXY_HOPS`), secret storage, backup owner, `ENCRYPTION_KEY` custody. | staging, launch |
| B7 | **Supplier and publisher authorisations**, supplier SKUs, costs, selling prices, real licence stock, authorised images. All 54 products are reference-only today. | launch |
| B8 | **Refund policy for keys already revealed** (`REFUND_REVEALED_KEYS`: deny or allow). | launch |
| B9 | **Fraud limits** (`FRAUD_FIRST_ORDER_CAP_CENTS`, `FRAUD_DAILY_SPEND_CAP_CENTS`) and rate-limit tuning, if wanted. | launch (optional) |
| B10 | **Launch scope:** the older roadmaps disagree on guest checkout and discounts. Discounts now exist; guest checkout does not. | planning |
| B11 | **Approval to send a breached-password lookup to a third party** (T3 option) or to use the offline list. | T3 |

## 4. Launch blockers (all must be true before `COMMERCE_ENABLED=true` in production)

1. B1 to B9 settled and entered; Admin > Configuration "Before real orders are taken" shows no missing line.
2. A Stripe test-mode run (T10) and a PayPal sandbox run (T11), each with a signed webhook, a partial and full refund, a webhook replay and a clean reconciliation run, repeated on staging (T9).
   Then the owner's explicit approval before live payment credentials or payment changes reach production.
3. Real email delivery confirmed for verification, reset, invitation and order emails.
4. T2 (database role), T1 (committed and CI green) and the backup and restore drill from `docs/OPERATIONS.md`, including revealing a key from a restored backup with the production `ENCRYPTION_KEY`.
5. T5 passed; T4 at least in report-only mode.
6. Administrator two-step sign-in checked once against the real production build.
7. Owner sign-off using `docs/PRODUCTION-COMMERCE-CHECKLIST.md`.

## 5. Document status

| Document | Status |
|---|---|
| `docs/LAUNCH-ROADMAP.md` (this file) | current: the short launch-blocker list |
| `docs/PROJECT_CURRENT_STATE.md` | current: full feature-by-feature audit with evidence (2026-11-10) |
| `docs/NEXT_DEVELOPMENT_PHASES.md` | current: prioritised work plan (phases 1–7) and the decision register, including new decisions D-07 to D-12 |
| `docs/PRODUCTION-COMMERCE-CHECKLIST.md`, `docs/LAUNCH-READINESS.md`, `docs/OPERATIONS.md`, `docs/PAYMENTS-STRIPE.md`, `docs/PAYMENTS-PAYPAL.md`, `docs/PAYMENTS-RECONCILIATION.md`, `docs/PAYMENTS-TEST-RUNS.md`, `docs/PAYMENT-PROVIDER-ACCEPTANCE.md`, `docs/JOBS.md`, `docs/CHECKOUT.md`, `docs/REFUNDS.md`, `e2e/README.md` | current, maintained with the code |
| `COMPLETION_GAP_ANALYSIS.md`, `CODEX_HANDOFF.md`, `CODEX_EXECUTION_ROADMAP.md`, `REGRESSION_RISK_REGISTER.md`, `BUSINESS_DECISIONS_REQUIRED.md` | 2026-11-07 audit set: superseded by this file; the risk register and the K2 plan remain useful reading. `BUSINESS_DECISIONS_REQUIRED.md` carries a 2026-12-10 note recording the Stripe + PayPal decision |
| `docs/PRODUCTION-GATE.md`, `docs/PAYMENT-PROVIDER-DECISION.md`, `docs/EMAIL-PROVIDER-REQUIREMENTS.md` | partly stale (say checkout, refunds or SMTP do not exist); the "who must decide" content still applies |
| `roadmap.md`, `docs/launch-plan/*`, `docs/final-audit/*` | history; do not read their status tables as current |

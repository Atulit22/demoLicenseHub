# LicenseHub: next development phases

Built from the audit in `docs/PROJECT_CURRENT_STATE.md` (2026-11-10). `docs/LAUNCH-ROADMAP.md` keeps the short launch-blocker list; this file is
the full, prioritised plan. Task ids T1–T9 and decisions B1–B11 are the ones already used in `docs/LAUNCH-ROADMAP.md`; new ones are numbered
from here.

**Priority:** P0 = launch blocker that is unsafe to skip · P1 = launch blocker or needed for safe operation · P2 = should ship at or soon after
launch · P3 = improvement. **Effort:** S < 1 day · M 1–3 days · L 1–2 weeks · XL > 2 weeks. **Status:** Done (this session) / Open / Blocked (on what).

## Critical path

```
B1 Stripe account ─┐
B2 SMTP + domain ──┼─► Phase 5 (real integrations) ─► Phase 6 (staging acceptance) ─► Phase 7 (go-live checks) ─► owner sign-off
B6 host + DB ──────┘                                        ▲
B7 suppliers, prices, stock ─► Phase 2/3 content ───────────┘
B3–B5 seller, legal, tax ─────────────────────────────────────────────────────────────► readiness page clear
```

Everything on the critical path waits for an owner decision or an external account. **The code is not the bottleneck.** Work in Phases 1–4 that
needs no decision can proceed in parallel and is listed first.

**Launch blockers** (must be done): every P0 and P1 below. **Optional before launch:** P2 and P3.

---

## Phase 1: Critical correctness and security

No defect that loses money, leaks a key or bypasses authorisation was found. What remains is defence in depth.

| Id | Pri | Task | Why | Status | Depends on | Files | Acceptance | Tests | Eff |
|---|---|---|---|---|---|---|---|---|---|
| T2 | P1 | Least-privilege database roles: `migrator` (DDL) and `app` (DML only, no `TRUNCATE`/`ALTER`, no `UPDATE/DELETE` on `AdminAuditLog`, `FulfilmentEvent`, `Invoice`) | Today the app's own credentials could erase the audit trail; the triggers stop UPDATE/DELETE but not TRUNCATE | **Script + proof done** (`3ecf7c0`); applying it on a hosted DB is Open | B6 to apply | new `prisma/roles.sql`, `docs/DATABASE.md`, `testdb.ts` | Script is idempotent; app runs with `app` role; `TRUNCATE "AdminAuditLog"` as `app` fails | Integration test that connects as `app` and attempts each forbidden statement | M |
| T4 | P1 | Content-Security-Policy, report-only first | Defence in depth against XSS | **Report-only done** (uncommitted; 0 reports on 9 public pages); enforcing is Open (D-13) | staging observation | `next.config.ts` or `src/proxy.ts` | Header present; no violations on the e2e journeys; then enforce | e2e asserts header; violation count 0 | M |
| P1-3 | P2 | Body-size limit in front of the webhook (platform/WAF) | The handler reads the whole body before its 256 KB check | **Done in the app** (capped streaming read, 413 before buffering); platform limit still to confirm on Netlify | B6 | host config, `docs/OPERATIONS.md` | Oversized request refused before the app | manual on staging | S |
| P1-4 | P2 | Inventory invariant check as a job (read-only), raising an exception on violation | The invariants in `src/server/testing/invariants.ts` only run in tests | **Done** (this session: hourly `checkIntegrity` job) | B6 for the scheduler | `src/server/jobs/`, `testing/invariants.ts` → shared module | Job runs every hour; a seeded violation raises one exception | jobs integration test with an injected violation | M |
| T3 | P2 | Breached-password check | Common-password reuse | Blocked (B11) | B11 | `src/server/auth/policy.ts` | Breached password refused at register/reset; service outage fails open with a log | unit + integration with a stubbed service | S |

## Phase 2: Core marketplace completion

| Id | Pri | Task | Why | Status | Depends on | Files | Acceptance | Tests | Eff |
|---|---|---|---|---|---|---|---|---|---|
| P2-1 | P0 | Load the real catalogue: products, prices, stock, authorised images for all ten menu groups | 54 reference products, no prices; Antivirus, VPN, Utility empty | Blocked (B7) | B7 | data import only (`npm run catalogue:import`, Admin > Products > Import) | Every menu item resolves to a product (`listed:true`) or is removed from `navigation.config.ts` | `navigation` unit test that no configured slug is missing | L |
| P2-2 | P1 | Add the Antivirus, VPN, Utility categories (and fix the Antivirus/VPN/Utility "View All" links, which are searches today) | Navigation must lead to real destinations | Blocked (B7: which products) | B7 | `scripts/catalogue/reference/*`, `navigation.config.ts` | "View All" goes to a category page with products | e2e: every nav link returns 200 with ≥1 product | S |
| P2-3 | P2 | Admin product image management (upload or URL + authorisation flag) | Images only arrive by import today | Open (image host choice) | image storage | `src/server/admin/parse.ts:149`, product page, storage adapter | Admin adds/removes/reorders images; unauthorised images never shown | integration + e2e | M |
| T7 | P1 | Customer data export and account deletion (mechanics) | Privacy regimes | **Export done** (uncommitted; `GET /api/customer/export`); deletion Blocked (retention: B5) | B5 for retention | new `/api/customer/export`, `/api/customer/delete` | Export JSON of own data; deletion anonymises while keeping legally required records | integration: ownership, rate limit, audit | M |
| P2-5 | P3 | Guest checkout | Conversion | Blocked (B10) | B10 | cart/checkout/auth | — | — | L |
| P2-6 | P3 | Navigation menus from the database | Merchandising without deploys | Open | P2-1 | new model + admin page | Admin edits menus; storefront updates without deploy | integration + e2e | M |

## Phase 3: Inventory and fulfilment

| Id | Pri | Task | Why | Status | Depends on | Files | Acceptance | Tests | Eff |
|---|---|---|---|---|---|---|---|---|---|
| P3-1 | P1 | **Withdraw a bad batch's unsold keys** | Recalled/leaked batch needed DB access | **Done** (`beb3e41`) | — | `repositories/adminLicences.ts`, batch page | Only available keys move; reserved/sold untouched; audited | 2 integration tests incl. a race | M |
| P3-2 | P2 | Low-stock email alert to operators (once per product per crossing) | Dashboard-only today | Open | B2 for delivery | `src/server/jobs/`, `templates.ts` | One email when a product crosses its threshold; none repeated until restocked | jobs integration | S |
| P3-3 | P2 | Bundle and non-key delivery types | A bundle holds one key per unit | Blocked (D-07) | D-07 | schema + fulfilment | Per D-07 | integration + e2e | L |
| P3-4 | P2 | Subscription expiry handling | `termMonths` exists; nothing acts on it | Blocked (D-10) | D-10 | jobs, account page | Per D-10 | integration | M |
| T5 | P1 | K2 load test: 200 buyers / 50 keys with independent invariant checks | Concurrency at scale is unproven | **Done** (uncommitted; `src/server/load/k2.load.ts`, docs/LOAD-TEST.md; PASS 3 runs) | none | new `scripts/load/*` or integration file | 50 fulfilled, 150 clean refusals, zero invariant violations, repeated runs | the test itself | M |
| P3-6 | P1 | Staging acceptance with ≥100 products and ≥1,000 keys | Earlier checkpoint requirement | Blocked (B6, B7) | staging | — | Import, browse, buy, reveal at that volume within agreed timings | e2e on staging | M |

## Phase 4: Admin and operations

| Id | Pri | Task | Why | Status | Depends on | Files | Acceptance | Tests | Eff |
|---|---|---|---|---|---|---|---|---|---|
| P4-1 | P1 | **Dead-lettered email: exception + "Send again"** | Failed email was only a count | **Done** (`fadbc65`) | — | `jobs/sendEmails.ts`, `repositories/emailOutbox.ts` | Exception raised once; retry audited; one attempt | 3 integration tests | S |
| P4-2 | P1 | **Customer email when a refund is confirmed** | Customer heard nothing on completion | **Done** (`16cbb34`, tests `26cc9ff`) | — | `repositories/refunds.ts`, `mail/templates.ts` | Exactly one email per refund, only after provider confirmation | 2 integration tests | S |
| P4-3 | P2 | Operator email on a new support ticket or licence report | Support is otherwise poll-only | Open | B2 for delivery; recipient decision (reuse `OPS_ALERT_EMAIL` or a new `SUPPORT_ALERT_EMAIL`) | `repositories/support.ts`, `licenceReports.ts` | One email per new ticket; no customer content beyond the ticket number | integration | S |
| P4-4 | P3 | Margin report (selling price vs. batch acquisition cost / supplier cost) | Costs recorded but unused | Open | real costs (B7) for meaning | `repositories/reports.ts`, reports page | Per-product revenue, cost, margin for a period; CSV | integration | M |
| P4-5 | P3 | Outbox browser (list dead/pending messages without bodies) | Faster diagnosis | Open | none | jobs page | Lists template, order, status, attempts; no recipient for non-super-admins | integration | S |
| T8 | P2 | Monitoring wiring: log shipping, `/api/health` uptime, job heartbeat alert | Nothing watches production | Blocked (B6) | B6 | host config, small `jobs` heartbeat check | Alert fires when a job has not run for N minutes | staging drill | S |

## Phase 5: Integrations

| Id | Pri | Task | Why | Status | Depends on | Acceptance | Eff |
|---|---|---|---|---|---|---|---|
| P5-1 | P0 | Stripe test-mode verification on staging: pay, decline, 3-D Secure, expire, refund (full + partial), webhook replay, Dashboard refund (provider case), test dispute | Adapter has never talked to Stripe | Blocked (B1, B6) | Each case observed in Stripe and in Admin; webhook replay changes nothing; recorded in `docs/PAYMENTS-STRIPE.md` | M |
| P5-2 | P0 | SMTP delivery for every template and the auth emails; SPF/DKIM/DMARC pass | Customers must receive keys-ready, reset and verification mail | Blocked (B2) | Each template received in a test inbox; headers pass | S |
| P5-3 | P2 | Stripe reconciliation report (payouts vs. ledger) | Finance check | Blocked (B1) | Daily report with zero unexplained differences | M |
| P5-4 | P3 | Supplier API integration(s) | Automated stock/delivery | Blocked (B7: which supplier, which API) | Per supplier | L–XL |
| P5-5 | P2 | Email bounce/complaint handling | Deliverability | Blocked (B2: provider-specific webhooks) | Bounced address flagged; no retries to it | M |

## Phase 6: Testing and staging

| Id | Pri | Task | Status | Depends on | Acceptance | Eff |
|---|---|---|---|---|---|---|
| T6 | P1 | Browser suite in CI (move the runner, Chrome on the CI image) + mobile and accessibility checks | **Browser job added** (uncommitted; replayed locally 124+29; never run on GitHub); accessibility checks Open | first push | CI job green on every push; axe has no serious violations on the main journeys | M |
| T9 | P0 | Staging environment parity: production build, Stripe test mode, real SMTP, managed PostgreSQL | Blocked (B1, B2, B6) | Full journey passes on staging | M |
| P6-3 | P1 | Migration rehearsal: `prisma migrate deploy` on a copy of staging data; restore drill revealing a key with the production `ENCRYPTION_KEY` | Blocked (B6) | Drill recorded in `docs/OPERATIONS.md` | S |
| P6-4 | P1 | Admin MFA on the production build in a browser | Blocked (staging) | Sign-in with TOTP and a recovery code | S |
| P6-5 | P2 | Non-Chromium smoke (Firefox, Safari) | Open | Journey passes | S |

## Phase 7: Production readiness

| Id | Pri | Task | Depends on | Acceptance |
|---|---|---|---|---|
| P7-1 | P0 | Readiness page shows nothing missing (seller, legal, tax, SMTP, Stripe live, jobs, alerts) | B1–B6 | Admin > Configuration clear |
| P7-2 | P0 | Backups enabled, restore drill done, key custody documented | B6 | Drill record |
| P7-3 | P1 | Security review of the deployed topology (`TRUSTED_PROXY_HOPS`, TLS, headers, WAF) | B6 | Checklist in `docs/PRODUCTION-GATE.md` signed |
| P7-4 | P0 | Owner sign-off with `docs/PRODUCTION-COMMERCE-CHECKLIST.md` | all above | Signed |

---

## Decision register

Decisions only the owner (or their advisers) can make. "Blocks" says whether development stops without it.

| Id | Decision | Why it matters | Choices | Recommendation | Technical consequence | Blocks |
|---|---|---|---|---|---|---|
| B1 | Payment provider + written acceptance of software-licence resale | Real money; Stripe restricts some resale models | Stripe (built) · another PSP (new adapter) · merchant of record | Stripe, **if** it confirms in writing that your resale model is acceptable | Stripe: none. Other: new adapter (M–L) | Phase 5, launch |
| B2 | Email provider and sending domain | Keys-ready, reset and verification mail | Any SMTP provider (SES, Postmark, Resend, SendGrid, Mailgun) | A transactional-only provider with good deliverability reporting (Postmark or SES) | Set `SMTP_URL`, `MAIL_FROM`; DNS records | Phase 5, launch |
| B3 | Seller identity | Footer, invoices, legal pages | — (facts) | — | Enter in Admin > Settings | launch |
| B4 | Terms, privacy, withdrawal and refund policy texts | Consumer law | — (counsel) | Have counsel draft them; never use generated text | Replace `src/lib/legal.ts` texts and versions | launch |
| B5 | Tax: countries, rates, B2B/B2C, invoices, retention | Wrong tax is a liability | — (adviser) | — | `TAX_RULES_JSON`, variant tax class, T7 retention | launch |
| B6 | Hosting, scheduler, database, secrets, backups, on-call | Where everything runs | Vercel Pro + managed Postgres · a container host + cron · other | Vercel Pro (the job endpoint already supports Vercel Cron) with a managed Postgres that has PITR | `vercel.json` crons, `CRON_SECRET`, `TRUSTED_PROXY_HOPS` | staging, launch |
| B7 | Suppliers, publisher authorisations, prices, stock, images | Nothing can be sold without them | — | Start with one supplier whose agreement you hold in writing | Data import; maybe an integration | launch |
| B8 | Refunds for keys already revealed | Abuse vs. consumer rights | deny (default) · allow with acknowledgement | Keep `deny` until counsel answers B4 | `REFUND_REVEALED_KEYS` | launch |
| B9 | Fraud caps | Card-testing and chargeback exposure | none · first-order cap · daily cap | Set both, conservatively, for the first weeks | env values | optional |
| B10 | Launch scope (guest checkout etc.) | Effort vs. conversion | include · defer | Defer guest checkout | — | planning |
| B11 | Third-party breached-password lookup | Privacy | k-anonymity API · bundled offline list · none | Offline list (no third party) | T3 | T3 only |
| D-07 | **New:** how bundles and non-key products are delivered | A bundle unit holds one key today | one composite key text per bundle · one key per component product · not sold | One key per component (clearer for customers and replacements) | Schema + fulfilment change (L) | P3-3 only |
| D-08 | **New:** supported currencies | Prices and Stripe amounts | EUR only · multi-currency | EUR only at launch | none (EUR is what the code does today) | none |
| D-09 | **New:** licence access during a dispute | A disputed key stays visible today | keep · hide until resolved · revoke on loss | Hide on dispute *lost* only, after counsel review | Provider-case handling change (S) | none |
| D-10 | **New:** subscription expiry rule | `termMonths` exists, nothing acts | show expiry only · notify before expiry · none | Show expiry date and send one reminder | Job + template (M) | P3-4 only |
| D-11 | **New:** warranty / replacement window for faulty keys | Licence reports have no time limit today | none · N days | Decide with B4 | Rule in `licenceReports.ts` (S) | none |
| D-12 | **New:** who receives support/ticket alerts | P4-3 | reuse `OPS_ALERT_EMAIL` · new `SUPPORT_ALERT_EMAIL` | A separate address | One env variable | P4-3 only |

## What can be built next without any decision

Done this session: T2 (script and proof; applying it needs B6), P1-4 (integrity job, `aed9541`), P3-1, P4-1, P4-2, and a lease-takeover bug in the email
sender (`42bfd16`). Next, in order: **T5** (K2 load test), **T6** (browser job in CI), **T4** (CSP report-only), **T7** mechanics (export now;
deletion behind a retention setting), **P4-5** (outbox browser), then the P3-2/P4-3 alert code paths (delivery waits for B2).

Pre-staging phase (2026-11-10, uncommitted, see docs/STAGING-READINESS.md): T4 report-only CSP, P1-3 webhook body limit, T7 data export, T5 load
test, T6 CI browser and load jobs, the proxy-hop diagnosis panel, and the production-build MFA check. Next without decisions: accessibility checks
in CI, the outbox browser (P4-5), the P3-2 / P4-3 alert code paths, and an HTTP load run against staging once it exists.

**Update 2026-11-16 (uncommitted):** P3-2 low-stock alert and P4-3 new-ticket alert are built as the `alertOperators` job (every 15 minutes; `SUPPORT_ALERT_EMAIL` optional, falls back to `OPS_ALERT_EMAIL`; delivery still waits for B2). P4-5 outbox browser is on Admin > Jobs (no recipients or text shown). T3 is done in its offline form (common-word, keyboard-run and repeat patterns in `src/server/auth/policy.ts`); the online breached-password lookup remains behind B11. Checks: typecheck, lint, 452/452 unit, 615/615 integration.

**Update 2026-11-16 (second pass, uncommitted):** T6 accessibility checks in CI (`e2e/a11y.mjs`, axe-core, 39 page scans, baseline of 3 known findings in `e2e/a11y-baseline.json` for the bug-fixing phase). P2-6 storefront menus editable in Admin (`docs/NAVIGATION.md`). P2-3 product image upload with PostgreSQL storage behind an `ImageStore` interface and mandatory rights recording (`docs/IMAGES.md`). T8 in-app part: job-heartbeat check (`src/server/jobs/jobHeartbeat.ts`). New migrations: `20261201000000_media_files`, `20261201000100_navigation_override` (additive). Still open and independent of decisions: P4-4 margin report (only meaningful once real costs exist), CLI catalogue importer XLSX stub (the admin importer reads XLSX already).

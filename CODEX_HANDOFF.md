> **Superseded 2026-11-10** by [docs/LAUNCH-ROADMAP.md](docs/LAUNCH-ROADMAP.md). Dated 2026-11-07; the code has since gained Stripe, SMTP, support, coupons and more, and the Windows test-teardown hang is worked around. Read as history.

# LicenseHub audit handoff

Audit date: 2026-11-07. Scope: source and documentation review, no application or database changes. This is an evidence-based snapshot, not a production certification. See [gap analysis](COMPLETION_GAP_ANALYSIS.md), [roadmap](CODEX_EXECUTION_ROADMAP.md), [decisions](BUSINESS_DECISIONS_REQUIRED.md), and [risks](REGRESSION_RISK_REGISTER.md).

## Repository and architecture

The active application is `licensehub-demo`; the sibling `_archive-sqlite-scaffold` is archived, not the current application. At audit start `main` was clean, at `b1bcccb`, three commits ahead of `origin/main` (`1a145a3`). No remote state was fetched. Next.js 16/React 19, TypeScript and Prisma 7 use PostgreSQL through `@prisma/adapter-pg`. `src/app` contains store, admin and API routes; `src/server` separates auth, commerce, repositories, services, admin, jobs and mail; catalogue import scripts live in `scripts`. `prisma/schema.prisma` defines catalogue, customer/admin identity, cart, order/payment/refund, inventory/assignments, audit, job/outbox and exception records. Twenty ordered migration directories extend the initial schema through `20261112000000_ops_exceptions`; their names are migration identifiers, not evidence of application to any particular database. No development database was inspected or migrated in this audit.

Storefront catalogues are database-backed; the server cart merges on sign-in. Checkout snapshots pricing and consent, creates an order and starts a provider payment. Provider events drive payment and fulfilment; reservation and allocation safeguards include database locks. Keys are encrypted; customer reveal is authorized and logged, while admin views mask keys. Customer sessions and admin RBAC/MFA are separate; origin checks and PostgreSQL rate limits guard endpoints. Refund ledger, admin workflows, job execution, outbox and operational exceptions exist. The built-in fake payment provider is development-only; no real provider or mail transport is implemented. Token emails use a separate sender from transactional outbox mail (`docs/JOBS.md`). Configuration and external scheduling remain essential.

## Evidence and limits

| Check | Result |
| --- | --- |
| `npm run catalogue:test` | 339 passed, 0 failed or skipped; unit and other non-database tests. |
| `npm run lint` | Passed. |
| `npm run typecheck` | Passed. |
| B6 targeted PostgreSQL integration | 14 passed, 0 failed on temporary embedded PostgreSQL; the runner exited only after its PostgreSQL process was stopped with elevated permission. See gap analysis for the teardown diagnosis and qualification. |
| Full integration, browser, build, live-provider and production checks | Not run in this audit. No conclusions about their current outcome. |

`src/server/testing/testdb.ts` creates isolated PostgreSQL databases and applies migration SQL; its reset truncates all tables in its own test database. For browser checks `e2e/README.md` requires a fresh disposable database, fake provider and local dev server. Browser preflight checks a name and selected tables, not proof that any arbitrary database is safe: always explicitly create a disposable database. CI (`.github/workflows/ci.yml`) configures typecheck, lint, unit, integration on PostgreSQL and build; no browser job is configured. CI configuration is not proof of a successful remote run.

## History and prior reports

`e7db684` adds B6 limiters and 14 integration cases; current code wires verify, resend account/address and password-change limits. `a308b84` rewrites the browser journey and adds customer/admin assertions, an independent AES-GCM oracle and preflight. Its commit message and `e2e/README.md` report 124 checks and fault injection; those historical claims were not independently replayed. `b1bcccb` changes only the limiter table documentation; defaults and handler references were inspected, but a complete mechanical comparison of every table entry was not repeated. Earlier Claude-attributed work is recorded in those commit messages; prior reports are `docs/final-audit/*` and `docs/launch-plan/*`, principally introduced by `2bc87c9`, `d29ea8c`, and `e63fbbe`. Relevant later commits include `b93c9f4` refunds, `54adbd9` audit merge, `b60db29` CI, `84933e7` fixtures, `ee23759` jobs, `752b247` cart, `d0828a0` checkout, and `1a145a3` lifecycle controls. Claims in historical reports must be checked against later code.

## Documentation conflicts

* `docs/launch-plan/CURRENT_STATE_AUDIT.md` and `CUSTOMER_JOURNEY.md` predate checkout/cart, CI and jobs commits; their missing-feature and dirty-tree assertions are historical. `IMPLEMENTATION_BACKLOG.md` still marks B6 and several shipped slices as outstanding. Acceptance criteria may remain incomplete even when an implementation exists.
* `docs/PRODUCTION-GATE.md` says checkout, refunds and fixtures do not exist; current checkout, `Refund` model and `scripts/dev-fixtures.ts` contradict it. It also mixes updated B6 text with old status. `docs/PAYMENT-PROVIDER-DECISION.md` says there is no refund ledger; `docs/REFUNDS.md` and schema show one. Provider selection remains unconfirmed.
* `docs/EMAIL-PROVIDER-REQUIREMENTS.md` describes only the earlier auth sender; `docs/JOBS.md` documents the later transactional outbox and its separate token-email path. Both are useful, but neither proves live delivery.
* `roadmap.md`, `docs/launch-plan/MASTER_ROADMAP.md`, backlog, checklist and final-audit overlap with differing dates, scope and priorities; e.g. guest checkout and discounts are launch-scope in the root roadmap but post-launch in the backlog. Owner must settle scope. `docs/final-audit` contains historical findings and later resolution notes; do not read old findings alone as current status.
* `src/server/commerce/payment.ts` header says there is no implemented provider; `providers/index.ts` includes a nonproduction fake. Code is authoritative. `docs/launch-plan/PRODUCTION_READINESS.md` calls the core production-grade, which this audit does not establish.

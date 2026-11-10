> **History, not current status.** Superseded by [docs/LAUNCH-ROADMAP.md](LAUNCH-ROADMAP.md); verified state and the prioritized list live there.

# LicenseHub — Implementation Backlog

Prioritised, actionable tasks grouped by milestone (see [MASTER_ROADMAP](MASTER_ROADMAP.md)). IDs match the roadmap
phases. **P0** = launch blocker, **P1** = before launch if at all possible, **P2** = soon after launch, **P3** = later.
Size: S ≤ 1 day, M ≤ 3 days, L ≤ 2 weeks. "Biz" = needs a business decision or input, not code.

Rule for every task: no PR merges without CI green; any new money/key path needs an integration test on PostgreSQL and,
for user-facing flows, a Playwright test.

---

## M0 — Stabilise (do first)

| ID | Task | Pri | Size | Depends on | Acceptance criteria |
| --- | --- | --- | --- | --- | --- |
| M0-1 | Commit the 98 uncommitted changes (refunds, cancellation, admin lifecycle, 3 migrations) in logical commits and push | P0 | S | — | `git status` clean; remote has migrations `20261107…`–`20261109…`; tests still 329/400 green. |
| M0-2 | Merge `origin/audit/final-delivery-review` into `main`, resolve conflicts (rateLimit, http, queries, adminCommerce, licences…) | P0 | M | M0-1 | `/robots.txt`, `/sitemap.xml` 200; `TRUSTED_PROXY_HOPS` honoured (test with rotated XFF); build passes **without** `DATABASE_URL`; all tests green. |
| M0-3 | Archive root SQLite scaffold, delete `base-wt/` and stray `*diff --numstat*` files; replace README with real setup guide | P0 | S | — | Root contains only `licensehub-demo` (or the app moved to root); README documents `db:dev`, env, tests. |
| M0-4 | CI pipeline: typecheck, lint, unit, integration (Postgres service), build | P0 | M | M0-2 | Runs on every PR; fails on any red step; < 15 min. |
| M0-5 | Record decisions D1–D9 (provider, entity/countries, guest checkout, delivery model, job runner, email, host, refund policy, key management) in `docs/DECISIONS.md` | P0 | S | Biz | Each decision has owner, date, rationale. |
| M0-6 | Dev fixtures command: admin, verified customer, sellable product with synthetic keys, fake tax rule — kept out of the public seed | P1 | M | — | `npm run db:fixtures` gives a buyable product on a fresh DB; "Test Publisher" no longer appears unless fixtures loaded. |

## M1 — Purchasable in sandbox

### Storefront & checkout (Phase A)

| ID | Task | Pri | Size | Depends on | Acceptance criteria |
| --- | --- | --- | --- | --- | --- |
| A1 | Server-backed basket: BasketProvider uses `/api/cart` (anonymous token in cookie/localStorage, customer cart when signed in); migrate existing local basket once | P0 | L | M0-2 | Basket survives device change after sign-in; server prices shown; local→server migration covered by E2E. |
| A2 | Storefront orderability respects the server commerce switch (public `commerceOpen` flag) | P0 | S | — | With tax rules missing, no "Add" buttons appear and the product says "not available to order". |
| A3 | Checkout page: sign-in gate, billing address (saved addresses), country, tax preview, VAT-inclusive total, Terms + withdrawal consent checkboxes, Place order → `POST /api/orders` → `POST /api/payments` → redirect | P0 | L | A1, C1, J4 | Happy path E2E in provider test mode; `price_changed`, `insufficient_stock`, `tax_unavailable`, `reservation_unavailable` each render a specific message; double-click creates one order and one payment. |
| A4 | Store consent (terms version, withdrawal acknowledgement, timestamp, IP hash) on the order | P0 | M | A3, J3 | Order row shows consent fields; admin order page displays them. |
| A5 | `/checkout/return` page polling order state with timeouts and messaging; cancel URL returns to checkout with basket intact | P0 | M | A3 | Paid → "Licence ready" with link; failed → retry; pending > 2 min → "we'll email you". |
| A6 | Real 404 status for unknown product/publisher slugs | P1 | S | — | `curl -I /products/nope` → 404 in production build. |
| A7 | Fix hero layout clipping at 768–1024 px | P2 | S | — | Visual check at 375/768/1024/1440. |
| A8 | Default listing hides reference-only items (toggle to show) | P1 | S | Biz | Launch catalogue shows only buyable products by default. |

### Payments (Phase C)

| ID | Task | Pri | Size | Depends on | Acceptance criteria |
| --- | --- | --- | --- | --- | --- |
| C1 | Provider adapter implementing `PaymentProvider` (hosted checkout, webhook verify via SDK, refunds, retrieve) and registered by config | P0 | L | D1 decision | Contract tests replay recorded test-mode payloads for paid, failed, 3DS, refund succeeded/failed, dispute; fake provider still refused in production. |
| C2 | Stale-payment job: `payment_pending` older than hold + 10 min → `retrievePayment` → apply paid/failed; still pending after 24 h → fail order + release keys + exception | P0 | M | C1, I7 | Integration test with fake provider in each branch; idempotent when run concurrently. |
| C3 | Daily reconciliation: provider payments/refunds for the day vs ledger; mismatches → exception | P0 | M | C1, E1 | Seeded mismatch appears in inbox; clean day produces no entries. |
| C4 | Late capture: `payment.paid` on failed/cancelled order → exception + (policy) automatic refund + customer email | P0 | M | C1, E1, G1 | Test: fail order, then deliver paid event → refund requested, exception created, no key assigned. |
| C5 | Webhook hardening: size limit at edge, log provider event ids, alert on signature failures spike | P0 | S | I5 | 1 MB body rejected before buffering; 10 bad signatures/min triggers alert. |
| C6 | Fraud controls: verified email required, per-customer daily spend cap, first-order cap, provider risk rules on | P0 | M | B4 | Configurable via env/admin; test shows cap refusal message. |

### Accounts & email (Phases B, G)

| ID | Task | Pri | Size | Depends on | Acceptance criteria |
| --- | --- | --- | --- | --- | --- |
| G1 | `EmailOutbox` table + writer inside business transactions + sender job with retries/backoff + provider message id | P0 | M | I7 | Crash after commit still sends exactly once (test). |
| B1 | Email provider adapter for `EmailSender` and outbox; SPF/DKIM/DMARC on domain | P0 | M | D6, I9 | Staging sends verification/reset from production domain; lands in inbox (mail-tester ≥ 9/10). |
| B2 | Production startup check: refuse to boot if accounts/commerce on and sender undelivering | P0 | S | B1 | Boot fails with clear message in a test env. |
| G2 | Templates: verify, reset, order received, payment failed, licence ready, order cancelled, refund issued, admin invite/reset | P0 | M | G1 | Snapshot tests; plain-text + HTML; company footer; no licence keys in body. |
| B3 | Licence library page (all keys across orders, reveal/copy, activation guide link) | P1 | M | — | E2E: two orders → both keys listed. |
| B4 | Require verified email to start payment | P0 | S | B1 | Unverified → 403 with "verify your email" + resend. |
| B5 | GDPR data export + account deletion (anonymise PII, keep accounting records) | P1 | M | Biz | Export JSON downloadable; deletion leaves orders with anonymised customer. |
| B6 | Rate limits for verify-email, resend-verification, customer password change | P1 | S | M0-2 | Integration tests like existing limiter tests. |

### Fulfilment & jobs (Phases D, I)

| ID | Task | Pri | Size | Depends on | Acceptance criteria |
| --- | --- | --- | --- | --- | --- |
| I7 | Job runner: authenticated `/api/internal/jobs/<name>` endpoints triggered by host cron (or Postgres queue), with run log table and overlap protection (advisory lock) | P0 | M | D5 | Jobs visible in admin "System ▸ Jobs"; two concurrent triggers run once. |
| D1 | Schedule `releaseExpiredReservations` every minute; auto-cancel unpaid `pending` orders past hold | P0 | S | I7 | Stock counts return to correct after hold; order shows `cancelled` with reason "reservation expired". |
| D2 | "Retry fulfilment" admin button (calls existing `fulfilOrder`), exception on failure, customer "slight delay" email | P0 | S | E1, G1 | Stock-out → restock → retry → order fulfilled → licence-ready email. |
| D4 | Split encryption/fingerprint keys with key ids; rotation script; escrow procedure | P0 | M | D9 | Rotation test re-encrypts all keys and all still reveal; fingerprints unchanged by encryption rotation. |
| K1 | Playwright E2E suite (customer happy path + 6 edge cases; admin import/price/refund) in CI against preview + provider test mode | P0 | L | A3, C1 | Runs per PR; green. |
| K2 | Load test: 200 concurrent buyers for 50 keys | P0 | M | A3 | Exactly 50 fulfilled orders, 150 clean `insufficient_stock`, reconciliation clean. |

## M2 — Operable

| ID | Task | Pri | Size | Depends on | Acceptance criteria |
| --- | --- | --- | --- | --- | --- |
| E1 | Exceptions inbox (model + page + actions) for all types in ADMIN_OPERATIONS §5 | P0 | L | — | Each type creatable in tests and resolvable with its action; resolved items audited. |
| G3 | Admin alerts (email digest + immediate for critical): low stock, out of stock, fulfilment failed, late capture, reconciliation mismatch, refund failed | P0 | M | G1, E1 | Configurable recipients; test sends. |
| D3 | Defective-key replacement flow (invalidate → assign new key to same order item → email → audit) | P1 | M | G1 | Replacement does not change order totals; access log keeps both. |
| D5 | Nightly inventory reconciliation report | P1 | M | I7, E1 | Report page + exception on mismatch. |
| E2 | Reports: daily sales, revenue by product/publisher, gross margin, refunds, inventory valuation; CSV export | P1 | L | — | Figures match SQL spot checks on seeded data. |
| E4 | Unified order timeline (status, fulfilment, payment, refund, email, access events) | P1 | M | G1 | Single chronological list on order page. |
| E5 | Audit/ledger tables protected by DB role (no UPDATE/DELETE for app role) | P0 | S | H5 | Attempted delete from app role fails in test. |
| F1 | Contact form + support tickets (customer, order link, status, admin queue, email replies) | P0 | M | G1 | Ticket round-trip in staging. |
| F2 | "Report a problem / request refund" on order line → ticket with eligibility shown | P0 | M | F1 | Revealed-key policy text shown; never auto-refunds. |
| F3 | Dispute webhook → revoke keys, exception, evidence pack (order, consent, access log) | P1 | M | C1, E1 | Test-mode dispute creates exception and revokes keys. |
| E6 | Resend "licence ready" email from admin | P1 | S | G2 | Audited. |

## M3 — Compliant & hardened (start Biz items in M0)

| ID | Task | Pri | Size | Depends on | Acceptance criteria |
| --- | --- | --- | --- | --- | --- |
| J1 | Company details in `site.ts` (legal name, address, registration, VAT id, support email) | P0 | S | Biz | Footer + invoices show them. |
| J2 | Legal pages: Terms, Privacy, Refund, Licence terms, Cookie notice (versioned) | P0 | M | Biz (lawyer) | Pages live; versions referenced from consent (A4). |
| J4 | Tax rules from adviser in `TAX_RULES_JSON`; tax class on every commercial product | P0 | S | Biz (adviser) | Admin configuration shows commerce enabled; tax computed per country in checkout. |
| J5 | Invoices + credit notes: model, sequential numbering per entity, PDF, account download, admin view (skip if merchant-of-record) | P0 | L | J1, J4, D1 | Every paid order has an invoice; every refund a credit note; numbers gap-free. |
| J6 | VAT-inclusive price display for B2C countries | P1 | M | J4 | Product and basket show gross price where required. |
| J7 | Record publisher resale authorisations per supplier/product; block promotion to commercial without it | P0 | S | Biz | Promotion refused without authorisation flag. |
| H1 | (via M0-2) trusted proxy identity | P0 | – | M0-2 | — |
| H2 | CSP with nonces (report-only → enforce) | P1 | M | — | No violations on all pages in report-only for a week. |
| H3 | Body size limits at edge for all API routes | P0 | S | I5 | 1 MB+ bodies rejected. |
| H4 | CAPTCHA on register, login after failures, checkout | P1 | M | — | Bot test script blocked. |
| H5 | DB roles: migrator / app / reporting; TLS required | P0 | M | I2 | App connects with least-privilege role over TLS. |
| H7 | Error monitoring + log shipping + alert routing | P0 | M | I2 | Thrown error in staging appears with release tag within 1 min. |
| H10 | External penetration test | P1 | – | M1 done | Findings triaged; criticals fixed. |
| I1 | Staging + production environments, separate DBs/keys, provider test vs live | P0 | M | D7 | Staging deploys on merge to main. |
| I3 | Release pipeline: build → `migrate deploy` → smoke test → traffic | P0 | M | I1 | Failed migration aborts release. |
| I4 | `/api/health` (liveness) + `/api/ready` (DB + migrations) | P0 | S | — | Used by host health checks. |
| I5 | CDN/WAF in front; origin locked to CDN | P0 | M | D7 | Direct origin request refused. |
| I6 | Managed Postgres PITR + daily off-site backup + restore drill (incl. encryption key) | P0 | M | D4 | Drill log with timings. |
| I8 | Uptime + synthetic checkout monitor | P1 | S | C1 | Alert on failure. |
| I9 | Domain, TLS, canonical redirects, email DNS | P0 | S | D7 | SSL Labs A; SPF/DKIM/DMARC pass. |
| J8 | Support process & SLAs; J10 runbooks | P1 | M | Biz | Documents approved by owner. |
| J9 | Privacy-friendly analytics + funnel (view → basket → checkout → paid) | P2 | S | J2 | Funnel visible. |

## M5 — Post-launch

| ID | Task | Pri |
| --- | --- | --- |
| P1 | Discount codes (model, admin, checkout, order snapshot uses existing `discountCents`) | P2 |
| P2 | Guest checkout via magic-link account creation | P2 |
| P3 | Back-order / notify-me | P2 |
| P4 | Multi-currency price lists | P3 |
| P5 | B2B: VAT-ID validation + reverse charge (domain support exists) | P3 |
| P6 | Customer 2FA | P3 |
| P7 | Product reviews | P3 |
| P8 | Supplier API auto-restock | P3 |
| P9 | Finer admin roles (support, finance, catalogue) | P2 |
| P10 | KMS envelope encryption for licence keys | P2 |

## Critical path

`M0-1 → M0-2 → M0-4 → (C1 ∥ G1/B1 ∥ I7) → A1 → A3 → A5 → C2/C4/D1/D2 → K1/K2 → E1/G3/F1/F2 → I1–I9 + J1–J7 → Soft launch`

Business-blocked items (start now, in parallel): D1 provider acceptance, J2 legal text, J4 tax rules, J7 publisher
authorisations, J1 company details.

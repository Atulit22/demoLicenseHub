> **History, not current status.** Superseded by [docs/LAUNCH-ROADMAP.md](LAUNCH-ROADMAP.md); verified state and the prioritized list live there.

# LicenseHub — Master Roadmap

From the state recorded in [CURRENT_STATE_AUDIT](CURRENT_STATE_AUDIT.md) (2026-11-05) to a production launch that takes
real money. Task-level detail with acceptance criteria lives in [IMPLEMENTATION_BACKLOG](IMPLEMENTATION_BACKLOG.md);
the go/no-go list is [LAUNCH_CHECKLIST](LAUNCH_CHECKLIST.md).

## Guiding principles

1. **Wire before you build.** Most server capability exists. Prefer connecting UI to tested APIs over new back-end code.
2. **One provider each.** One payment provider, one email provider, one host. No abstractions beyond what exists.
3. **Every money or key movement has an owner when it goes wrong.** Every failure path ends in either an automatic
   recovery or an item in the operator's exceptions queue — never silence.
4. **Business decisions are inputs, not code guesses** (tax rates, refund policy, legal text, countries).
5. **Keep PostgreSQL.** It is already the runtime database and the concurrency design depends on it.

---

## Early architectural decisions (make in Milestone 0)

| # | Decision | Recommendation | Why it matters now |
| --- | --- | --- | --- |
| D1 | Payment provider | A hosted-checkout provider that has **accepted the software-key resale business model in writing** (e.g. Stripe Checkout, Paddle, Adyen). If you want to avoid VAT registration across jurisdictions, evaluate a **merchant-of-record** (Paddle / Lemon Squeezy-type) — it changes tax, invoices and refunds design. | Determines webhook format, refund API, whether you build invoicing/tax at all. |
| D2 | Seller of record & countries | Decide entity and initial countries (e.g. EU + UAE only). | Drives tax rules, legal text, currency. |
| D3 | Guest checkout | **Accounts-only for launch** (already built; keys need a secure place to be revealed). Add guest later via magic-link account. | Avoids a second delivery path at launch. |
| D4 | Delivery model | **Reveal in account + "your licence is ready" email with a sign-in link** (no key in email body). | Keeps keys out of mailboxes; uses the existing reveal + access log. |
| D5 | Job runner | **Host cron hitting authenticated internal endpoints** (or a Postgres-backed queue such as `pg-boss` if the host supports workers). No Redis needed. | Required for holds, reconciliation, email retries, alerts. |
| D6 | Email provider | Any transactional provider with domain authentication + webhooks for bounces (Postmark, SES, Resend…). | Unblocks accounts and delivery. |
| D7 | Hosting | A Node host with long-running process or cron support + managed PostgreSQL with PITR, behind a CDN/WAF. | Background jobs and edge protection. |
| D8 | Refund policy | Business-approved: window, revealed-key rule (`REFUND_REVEALED_KEYS`), replacement-first for defective keys. | Encoded in UI copy and admin flow. |
| D9 | Encryption keys | Split `ENCRYPTION_KEY` into encryption key + fingerprint key, add key version, define escrow. | Must happen **before any real key is imported** — changing later means re-encrypting stock. |

---

## Milestones

| Milestone | Goal | Phases touched | Exit criterion |
| --- | --- | --- | --- |
| **M0 Stabilise** (≈1 wk) | Safe base to build on | H, I | Uncommitted work committed; audit branch merged; CI green; decisions D1–D9 recorded. |
| **M1 Purchasable (sandbox)** (≈3–4 wks) | A customer can buy and receive a key end-to-end with the provider **test mode** | A, B, C, D, G | Playwright E2E: browse → pay (test card) → webhook → key revealed → email received. |
| **M2 Operable** (≈2–3 wks) | Owner can run the business without the database | D, E, F | Every exception path appears in admin with an action; reports; jobs scheduled. |
| **M3 Compliant & hardened** (≈2–3 wks, parallel with M2) | Legal, tax, security, infra ready | H, I, J | Launch checklist security + legal + infra sections all ticked. |
| **M4 Soft launch** | Real money, limited catalogue, invited customers | all | 2 weeks of clean reconciliation; no P1 incidents. |
| **M5 Growth** (post-launch) | Discounts, guest checkout, B2B, multi-currency, reviews, analytics depth | A, F, J | — |

Dependencies: **M0 → M1 → M2**; M3 runs alongside M2 but its legal/tax items are **business-blocked** and should start
in M0. M4 requires M1–M3 complete.

```
M0 ──► M1 (checkout + payment + email + jobs) ──► M2 (ops) ──┐
  └──► M3 business/legal track (starts immediately) ─────────┴──► M4 soft launch ──► M5
```

---

## Phase A — Core Storefront

- **Status:** PARTIALLY COMPLETE. Browsing is complete; buying is not.
- **Completed:** home, catalogue, filters/sort/pagination, product detail with variants, publisher/category pages,
  wishlist, compare, help centre, basket drawer (local).
- **Partial:** basket (local only; ignores server commerce state); SEO (robots/sitemap on unmerged branch); soft 404.
- **Missing:** server-backed basket, checkout form, order review with tax, terms/withdrawal consent, payment redirect,
  return/confirmation page, VAT-inclusive pricing display per country, trust content (company, support, policies).
- **Dependencies:** C (provider), J (tax rules, legal text), B (sign-in during checkout).
- **Tasks:** A1 server basket sync + local→server migration on load/sign-in; A2 hide "Add" when commerce disabled
  (read `/api/cart/check` or a public `commerceOpen` flag); A3 checkout page (address, tax preview, consent checkboxes,
  idempotent "Place order" → `POST /api/orders` → `POST /api/payments` → redirect); A4 `/checkout/return` polling order
  state; A5 order confirmation page; A6 merge audit-branch SEO fixes, real 404 status; A7 fix hero layout; A8 remove test
  fixtures from public seed.
- **Outcome:** a visitor can go from product to paid order without dead ends.
- **Testing:** Playwright E2E for happy path, price change at checkout, stock-out at checkout, cancel at provider,
  double-click "Place order", back button from provider.
- **Definition of Done:** E2E suite green in CI against provider test mode; Lighthouse a11y ≥ 95 on checkout; no
  disabled-forever buttons anywhere.
- **Priority:** **Critical.**

## Phase B — Authentication & Customer Accounts

- **Status:** PARTIALLY COMPLETE (built, not deliverable in production).
- **Completed:** register, login, server sessions, logout, email verification, password reset, change password,
  addresses, order list/detail, licence reveal, unpaid-order cancel, cart merge on sign-in (server).
- **Partial:** emails only in dev outbox; browser verification not done this audit.
- **Missing:** real email delivery; "licence library" view across orders; account deletion + data export (GDPR);
  require verified email before payment (decide); optional 2FA for customers (post-launch); sign-in during checkout
  with basket preservation.
- **Dependencies:** G (email provider).
- **Tasks:** B1 plug email provider into `EmailSender`; B2 start-up check refusing production with commerce on and no
  sender; B3 licence library page; B4 verified-email gate on `POST /api/payments` (recommended, cuts fraud); B5 GDPR
  export/delete (anonymise orders, keep accounting records); B6 rate limits for verify/resend/customer-password.
- **DoD:** a new customer receives verification and reset emails in staging from the production sending domain;
  E2E covers register → verify → buy → reveal.
- **Priority:** **Critical** (B1, B2, B4), High (B3, B5), Medium (B6).

## Phase C — Commerce & Payments

- **Status:** PARTIALLY COMPLETE — architecture complete, no real provider.
- **Completed:** provider interface, idempotent payment start, hold re-check/extension, signed webhook + replay ledger,
  amount/currency matching, auto-fulfil on paid, refund events.
- **Missing:** real provider adapter; abandoned-payment expiry; reconciliation job (`retrievePayment`); handling of late
  `payment.paid` on a failed/cancelled order (auto-refund or exception); webhook endpoint hardening (IP allow-list
  optional, body-size limit before buffering); fraud controls (velocity limits, provider risk signals, 3DS).
- **Dependencies:** D1 decision; I (public HTTPS URL for webhooks).
- **Tasks:** C1 provider adapter implementing `PaymentProvider` (+ contract tests replaying recorded provider payloads);
  C2 `expireStalePayments` job (payment_pending > hold + grace → query provider → settle or fail + release keys);
  C3 reconciliation job (daily: provider payments/refunds vs ledger, mismatches → exceptions); C4 late-capture handler
  (paid after failed → create exception + optional automatic refund); C5 3DS/SCA via hosted page; C6 fraud rules
  (per-customer/day spend cap, first-order cap, block disposable emails — configurable).
- **DoD:** in provider test mode: success, decline, 3DS challenge, abandoned, duplicate webhook, out-of-order webhook,
  late success all produce the correct final state, verified by integration + E2E tests.
- **Priority:** **Critical.**

## Phase D — Licence Inventory & Fulfilment

- **Status:** PARTIALLY COMPLETE — core allocation is production-grade; operations around it are missing.
- **Completed:** encrypted import (CSV/XLSX), batches/provenance/cost, duplicate detection by fingerprint, atomic
  reservation, assignment, reveal-as-delivery, disable/invalidate/revoke, low-stock query.
- **Missing:** scheduled expired-hold sweep; fulfilment-failure alert + retry UI; back-order/"notify me" policy for
  stock-outs; defective-key replacement flow; inventory reconciliation report; key-encryption split/rotation/escrow;
  supplier API integration (post-launch).
- **Tasks:** D1 schedule `releaseExpiredReservations` (every minute); D2 "Retry fulfilment" button + exception entry
  when `fulfilment=failed`; D3 replacement flow (mark delivered key defective → assign a new key to the same order item →
  audit + email); D4 split keys + key version on fingerprint + rotation script; D5 reconciliation report (count by status
  per variant vs assignments vs orders; any orphan → exception); D6 out-of-stock storefront behaviour (hide Add, show
  "notify me" later).
- **DoD:** chaos test: kill the process between payment and fulfilment → next webhook retry or job heals it; replacement
  E2E passes; reconciliation shows zero discrepancies on staging after a load test of 200 concurrent buyers for 50 keys.
- **Priority:** **Critical** (D1, D2, D4), High (D3, D5), Medium (D6).

## Phase E — Admin & Business Operations

- **Status:** PARTIALLY COMPLETE — CRUD and controls are strong; operator visibility is thin.
- **Completed:** see [ADMIN_OPERATIONS](ADMIN_OPERATIONS.md) §2.
- **Missing:** exceptions/inbox page; fulfilment retry; resend notification; sales/margin/inventory reports with CSV
  export; low-stock notifications; audit-log immutability at DB level; support-ticket view (Phase F).
- **Tasks:** E1 Exceptions inbox (failed fulfilment, late capture, reconciliation mismatch, refund failed, webhook
  rejected, email bounced); E2 reports (daily sales, revenue by product/publisher, gross margin from `acquisitionCostCents`,
  refunds, inventory valuation) + CSV; E3 low-stock email/digest; E4 order timeline view (status events + fulfilment
  events + payments + refunds + emails in one list); E5 audit-table DB role without UPDATE/DELETE.
- **DoD:** a staff member can run a full simulated week (stock-out, failed payment, refund, defective key) in staging
  without SQL.
- **Priority:** **High** (E1 is Critical).

## Phase F — Cancellations, Refunds & Support

- **Status:** PARTIALLY COMPLETE (server ledger done; customer side and support absent).
- **Completed:** customer cancel unpaid order; admin cancel; refund ledger (full/partial/per-line), provider idempotency,
  retries, revealed-key policy, key revocation on refund.
- **Missing:** customer refund/return request; support channel; dispute/chargeback handling; refund notifications;
  credit notes.
- **Tasks:** F1 contact/support form → ticket table + admin queue (keep it simple; or integrate a helpdesk via email);
  F2 "Request refund / report a problem" on order detail (reason, eligible lines; creates ticket, never auto-refunds);
  F3 dispute webhook → freeze/revoke keys + exception; F4 credit note generation on refund (with Phase J invoices).
- **DoD:** each support scenario in [CUSTOMER_JOURNEY](CUSTOMER_JOURNEY.md) §6 has a working path.
- **Priority:** **High** (F1, F2, F3 before launch), Medium (F4 depends on invoice decision).

## Phase G — Notifications & Communication

- **Status:** NOT STARTED (only auth email interfaces exist).
- **Missing:** provider integration, transactional outbox, templates, admin alerts.
- **Tasks:** G1 `EmailOutbox` table written **inside** the business transaction, sent by a job with retries/backoff;
  G2 templates: verify, reset, order received, payment failed, licence ready, refund issued, order cancelled, admin
  invite/reset; G3 admin alerts: low stock, fulfilment failed, late capture, reconciliation mismatch, refund failed;
  G4 bounce/complaint webhook → mark email undeliverable; G5 plain-text + HTML, brand, company footer.
- **DoD:** every state change listed in G2 sends exactly one email even with process crashes (outbox test).
- **Priority:** **Critical.**

## Phase H — Security & Reliability

- **Status:** PARTIALLY COMPLETE — application layer strong, edge and ops weak.
- **Tasks:** H1 merge trusted-proxy rate-limit fix; H2 CSP with nonces; H3 request body size limit before buffering;
  H4 CAPTCHA/turnstile on register, login after N failures, and checkout; H5 split DB roles (app vs migration vs
  read-only reporting; audit insert-only); H6 DB TLS required; H7 error monitoring (Sentry-class) + log shipping;
  H8 dependency audit in CI; H9 secrets in host secret store, rotation runbook; H10 penetration test before launch.
- **Priority:** **Critical** (H1, H3, H5, H7), High (H2, H4, H6, H10), Medium (H8, H9).

## Phase I — Production Infrastructure

- **Status:** NOT STARTED.
- **Tasks:** I1 CI (typecheck, lint, unit, integration on Postgres service, build, E2E on preview); I2 staging + production
  environments with separate DBs and provider test/live keys; I3 migration-on-deploy (`prisma migrate deploy`) with
  backward-compatible migrations; I4 health/readiness endpoint; I5 CDN/WAF in front, origin locked to CDN; I6 managed
  Postgres with PITR + daily logical backup + monthly restore drill; I7 cron/job runner; I8 uptime + synthetic checkout
  monitor; I9 domain, TLS, email DNS (SPF/DKIM/DMARC).
- **Priority:** **Critical.**

## Phase J — Business Readiness

- **Status:** NOT STARTED (business inputs).
- **Tasks:** J1 company details into `site.ts`; J2 Terms, Privacy, Refund, Licence terms, Cookie notice pages; J3 EU
  withdrawal-right consent capture stored on the order; J4 tax rules from adviser → `TAX_RULES_JSON`, tax class per
  product; J5 invoice + credit-note model, sequential numbering, PDF, download in account (skip if merchant-of-record);
  J6 VAT-inclusive display for B2C where required; J7 reseller authorisations per publisher recorded; J8 support process
  and SLAs; J9 privacy-friendly analytics + conversion funnel; J10 operational runbooks (see
  [ADMIN_OPERATIONS](ADMIN_OPERATIONS.md) §6).
- **Post-launch:** discount codes, campaigns, multi-currency, B2B VAT-ID reverse charge, reviews.
- **Priority:** **Critical** (J1–J5, J7), High (J6, J8, J10), Medium (J9).

## Phase K — Quality Engineering (added)

Not in the brief but required: the repository has excellent unit/integration tests and **no browser tests**.
- K1 Playwright suite for customer and admin journeys; K2 load test of concurrent purchase of the last keys; K3 chaos
  tests for crash between steps; K4 synthetic production checkout (small real purchase, auto-refunded) daily.
- **Priority:** **Critical** (K1, K2).

---

## Launch blockers (must be done before real money)

1. Checkout UI + server basket (A1–A5).
2. Real payment provider in live mode with written acceptance (C1, D1 decision).
3. Email delivery + transactional emails (B1, G1–G3).
4. Job runner with hold sweep, stale-payment expiry, reconciliation (C2, C3, D1, I7).
5. Exceptions inbox + fulfilment retry (E1, D2).
6. Encryption-key split, escrow and restore drill **before importing real keys** (D4, I6).
7. Legal pages, company details, withdrawal consent, tax rules, invoices (J1–J5).
8. Trusted-proxy fix, body-size limit, DB roles, monitoring (H1, H3, H5, H7).
9. CI, staging, backups, WAF (I1–I6).
10. Source control cleaned up (M0).

## Can wait until after launch

Guest checkout, discount codes and campaigns, multi-currency pricing, B2B reverse charge, customer 2FA, product reviews,
supplier API integrations, back-order/notify-me, advanced analytics, finer admin roles, CSP report-only → enforce
tightening.

## Key technical risks

| Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- |
| Payment provider refuses key-resale business | Medium | Blocks launch | Get written acceptance first (M0). Have a second candidate. |
| Uncommitted work lost | Medium | Weeks of rework | Commit and push in M0, today. |
| Audit branch merge conflicts | High | Days | Merge early, before new feature work. |
| Captured payment with no fulfilment and no alert | Medium | Chargebacks, trust | C4, E1, G3. |
| Losing `ENCRYPTION_KEY` | Low | **All stock unrecoverable** | Escrow + restore drill (D4/I6). |
| Card-testing attacks on checkout | High once live | Fees, provider ban | H4, C6, provider Radar-type tools. |
| Selling keys without publisher authorisation | Business | Legal | J7; keep reference listings non-orderable. |

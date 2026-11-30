# Audit for the client-server fulfilment workflow (2026-11-22)

Stage 0 of the "client requirement implementation" brief. Read-only: **no application code was changed to produce this.** Evidence is
file paths in this repository (`licensehub-demo/`). Where a claim could not be checked it says so.

## 0. Starting point

| Item | State |
|---|---|
| Stack | Next.js 16.4 (App Router, Cache Components), React 19.3, Prisma 7 + `@prisma/adapter-pg`, PostgreSQL, Stripe over `fetch`, nodemailer. `AGENTS.md` says this Next.js has breaking changes: read `node_modules/next/dist/docs/` before writing Next code. |
| Git | `main`, **86 files modified and 25 untracked, uncommitted** (including `prisma/schema.prisma` and migration `20261203000000_expiry_controls`). That is somebody's unfinished work; it is the baseline. Nothing of it is reverted or committed by this task. |
| Sibling folders | `licensehub-a2`, `licensehub-backup-*`, `licensehub-demo-next-upgrade`, `_archive-sqlite-scaffold` sit next to the project. All work happens in `licensehub-demo/` only. |
| Baseline tests | typecheck: pass. Unit (`npm run catalogue:test`): **488 / 488**. Integration (`npm run test:integration`): see section 6 (run was started before any change). |

## 1. What is already implemented (and must be preserved)

| Area | Where | Notes |
|---|---|---|
| Customer auth (register, verify email, reset, sessions, `__Host-` cookies) | `server/auth/*`, `services/authHandlers.ts` | Email verification is **required before an order or payment** (`403 email_not_verified`). |
| Admin RBAC + MFA + invitations + append-only audit log | `server/auth/permissions.ts`, `repositories/adminAudit.ts` | Every admin route declares a permission; `architecture.test.ts` enforces it. |
| Catalogue, publishers (brands), categories, subcategories, families, variants | `prisma/schema.prisma` | `Publisher.slug`, `Category.slug`, `ProductVariant.slug` are `@unique`. `ProductSlugAlias` records old product slugs. |
| Server cart, coupons, tax (`TAX_RULES_JSON`), consent snapshot, order creation, idempotency key per (customer, key) | `commerce/order.ts`, `repositories/orders.ts`, `carts.ts` | Order stores copies of addresses/prices; never joins to live products. |
| Order state machine | `commerce/status.ts` | Validated transition tables for order, payment, fulfilment, licence. Mirrored by Prisma enums and a sync test. |
| Payment layer (provider-neutral) | `commerce/payment.ts`, `repositories/payments.ts`, `providers/stripe.ts`, `providers/fake.ts` | Hosted Stripe Checkout; HMAC webhook verification (300 s tolerance, 256 KB cap); dedupe on unique `(provider, eventId)`; amount/currency checked on every event; late-capture auto-refund + exception; refund ledger; provider cases (disputes). Paid status is only ever set from a verified provider event. |
| Invoices | `repositories/business.ts`, `invoices/pdf.ts` | Gap-free numbering inside the payment transaction. |
| Email outbox | `repositories/emailOutbox.ts`, `jobs/sendEmails.ts` | Written in the business transaction, `FOR UPDATE SKIP LOCKED` claim with lease, exponential backoff, dead-letter + exception. **This is the pattern to reuse for the client-order outbox.** |
| Job runner | `server/jobs/*`, `/api/internal/jobs/[name]`, `netlify/functions/jobs-*.mts`, `JobRun` | `JOBS_SECRET` bearer, overlap guard, no in-process timers. |
| Ops exceptions, rate limits (PostgreSQL), CSP report-only, security headers, Origin check | `repositories/opsExceptions.ts`, `rateLimit.ts`, `next.config.ts`, `commerce/http.ts` | |
| SEO partials | `lib/seo.ts` (Product JSON-LD, safely escaped), `app/sitemap.ts`, `app/robots.ts`, `proxy.ts` (real 404 for unknown product slug) | |
| Admin console and customer account | `app/admin/(console)/orders`, `components/auth/OrdersPanel.tsx` | Orders list/detail, cancel, refund, invoice, fulfilment retry; customer orders, invoices. |
| Tests | 488 unit, ~600 integration (real PostgreSQL per file), `e2e/*.mjs` (browser), `server/load/k2.load.ts` (in-process, not HTTP) | |

## 2. What needs modification

1. **Order lifecycle.** Current statuses: `pending, payment_pending, paid, processing, fulfilled, completed, cancelled, refunded, partially_refunded, failed`. Missing: the two forwarding states (`notification_pending`, `sent_to_client`). The brief's `CONFIRMED` is semantically what `paid` already is (see decision D1).
2. **Checkout is built around key reservation.** Order creation reserves `LicenceInventory` rows (`repositories/reservations.ts`), `startPayment` refuses unless the order still holds live reserved keys (`checkPayable` -> `lockAndCheckHold`), `PAYMENT_HOLD_MINUTES` governs the hold, and `releaseExpiredReservations` frees them. All of that must stop gating checkout.
3. **Fulfilment is automatic and key-based.** `processEventAndFulfil` calls `fulfilOrder` straight after a paid event (`repositories/payments.ts`); `POST /api/fulfilment` retries it. This becomes: paid -> enqueue client notification (same transaction) -> manual fulfilment by admin.
4. **Product availability is derived from key stock** (`ProductVariant.stockQuantity` comment: "Licence-key products derive stock from LicenceInventory"; `orderability()` in `commerce/variant.ts` needs confirmed availability). Without keys this needs another source (decision D3).
5. **Customer UI shows keys.** `components/auth/OrdersPanel.tsx`, `GET /api/orders/[id]/licences`, `POST .../reveal`, report route. Remove from customer view; replace with status tracking.
6. **Emails say "licence ready".** `mail/templates.ts` / `fulfilOrder` email. The site must never claim delivery just because the order was forwarded.
7. **Refunds and support.** Refund policy has a "revealed key" branch (`REFUND_REVEALED_KEYS`); support categories include `licence_key`; `LicenceReport` flow. Keep for history, stop creating new ones.
8. **Admin orders page** lacks forwarding state, delivery attempts, external reference, internal notes, fulfilment-status control.
9. **Product URLs** are `/products/<slug>` (`proxy.ts`, `lib/productPath.ts`); brand URL is `/publishers/<slug>`; category is a query string (`/products?category=`). Brief wants `/microsoft`, `/microsoft/windows-11-pro`, `/operating-systems`.
10. **Payments:** Stripe only. Stripe env names are `PAYMENT_SECRET_KEY` / `PAYMENT_WEBHOOK_SECRET`, the brief asks for `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` (support both; do not break existing deployments).
11. **Checkout fields:** name, company, address, city, region, postal code, country, VAT id exist. **Phone is not collected at checkout** (exists on `Customer`/`Address`). Postal code is optional and not validated per country. VAT number is not format-checked.

## 3. What needs to be added

* **Client integration service** (`server/integrations/clientOrders/`): config, HTTPS-only fixed base URL, bearer auth, timeout, retries with exponential backoff + jitter, idempotency key, payload builder (minimised PII), mock adapter, redaction, SSRF guard.
* **Transactional outbox** table (`ClientOrderDelivery`) + attempt log table, enqueued inside the transaction that records the verified payment, delivered by a new job (`deliverClientOrders`, same pattern as `sendEmails`, plus a Netlify scheduled function), dead-letter + `OpsException`, admin retry.
* **Order extras:** `externalReference` (unique), `OrderNote` (internal only), fulfilment events for manual steps (reuse `OrderStatusEvent`).
* **Admin:** orders list columns, order detail (notification status, attempts, logs, notes, history), retry button, fulfilment-status update (new permission), audit entries.
* **Customer:** order tracking timeline (confirmed, sent to fulfilment team, being prepared, fulfilled), receipt/invoice link (invoice already exists).
* **PayPal provider** (Orders v2, server-side capture verification, `verify-webhook-signature`), sandbox config, refunds, wired through the existing `PaymentProvider` interface and webhook route `/api/payments/webhook/[provider]`.
* **SEO routing:** top-level `/[brand]`, `/[brand]/[product]`, `/[category]`; reserved-slug list; slug validation; 308 redirects from `/products/<slug>`, `/publishers/<slug>`, and from `ProductSlugAlias`; canonical, Open Graph, BreadcrumbList, breadcrumbs UI; sitemap split by type.
* **Scalability:** Redis-backed (or equivalent) rate limiting and cache for anonymous traffic, query/index review, k6 scripts, monitoring/error-tracking hooks, infrastructure document.
* `.env.example` entries for the new variables; tests for every item in brief section 10.

## 4. What can be removed or deprecated (never blindly dropped)

| Item | Plan |
|---|---|
| Automatic key allocation on payment (`fulfilOrder` call in `processEventAndFulfil`) | Disable behind the new workflow; keep function for historical orders. |
| Key reveal (`/api/orders/[id]/licences/.../reveal`) and customer key display | Remove from UI; route answers `410 Gone`. Existing assignments stay in the database. |
| Reservation at checkout, `PAYMENT_HOLD_MINUTES`, `releaseExpiredReservations` for new orders | Stop reserving; keep job for legacy reservations until none remain, and keep `cancelExpiredUnpaidOrders` (it is about unpaid orders, not keys). |
| `LicenceInventory`, `LicenceAssignment`, `LicenceBatch`, `LicenceReport`, `LicenceAccessLog`, `FulfilmentEvent`, admin licence pages/import | **Retain read-only.** No table drop, no data deletion. Retention period is a client decision (D2). `ENCRYPTION_KEY` must stay: it also encrypts admin MFA secrets and historical keys. |
| `REFUND_REVEALED_KEYS`, `licence_key` support category | Leave for historical orders. |

## 5. Potential security and scalability issues found

| # | Finding | Severity |
|---|---|---|
| A1 | `src/proxy.ts` runs a **database query on every `/products/:slug` request** (`productSlugExists`). At the target concurrency this puts one DB round trip in front of every product page, including cache hits. Needs an in-memory/CDN-cached existence check or removal in favour of route-level `notFound()` + status handling. | High (scale) |
| A2 | Rate limiting is **one PostgreSQL row write per limited request** (`rateLimit.ts`). Fine for login/checkout; it would be the hottest write path for anonymous cart creation and search at 15-20k users. Move anonymous limits to Redis or the CDN/WAF. | High (scale) |
| A3 | Netlify default pool is 3 connections per instance (`db/prisma.ts`). Total = instances x 3 against the provider's limit; only a staging test shows the ceiling. Needs a transaction-mode pooler. | Medium |
| A4 | Checkout serialises on a product's licence rows (documented in `docs/LOAD-TEST.md`). Removing reservations removes this contention, which helps scale. | Info |
| A5 | **No outbound HTTP wrapper exists**; Stripe calls `fetch` directly. The new integration must not copy that: fixed configured origin, https only, no redirects followed, block private/link-local/loopback addresses after DNS resolution, response size cap, no credentials in logs. | High (SSRF, new code) |
| A6 | Load test (`k2.load.ts`) is in-process: no HTTP, TLS, cold starts or pooler. **No claim about 15-20k concurrent users can be made yet.** | Info |
| A7 | CSP is report-only (not enforcing). | Medium |
| A8 | Runtime DB role owns tables (audit-log trigger bypassable by `TRUNCATE`). `prisma/roles.sql` exists, not applied to any hosted DB. | Medium |
| A9 | `TRUSTED_PROXY_HOPS` must match topology or rate limits are shared/forgeable. | Medium (config) |
| A10 | Single `sitemap.ts` capped at 5,000 products; no `sitemap index`. | Low |
| A11 | Order-status enum is a PostgreSQL enum: adding values is `ALTER TYPE ... ADD VALUE`, which cannot be used in the same transaction that adds it. Migration must be split in two. | Info |
| A12 | Local Node is v26.13, CI and Netlify use 22. | Low |

No committed secrets were found in tracked files. `.env.local` was not read.

## 6. Test baseline

Recorded before any change (dirty working tree, Node 26.13): typecheck pass; unit **488/488**; integration **679/682, 3 failing**.

The 3 failures are all in `src/server/admin/admin.integration.ts` (publishers audit list, audit-log filter count, audit/change atomicity). Each sees one extra
`admin.login` audit row (`['admin.login','publisher.create','publisher.update']` instead of two rows; 4 vs 3; 2 vs 1). That is consistent with the uncommitted
edits to `server/auth/admin.ts` / `server/admin/audit.ts` (admin sign-in now audited) while the test expectations were not updated. They fail **before** this task
touches anything; they will be reported as pre-existing and not "fixed" by weakening the assertions without the owner's say-so.

## 7. Decisions needed before Stage 1 (with recommendations)

* **D1 Status naming.** Recommend keeping `paid` as the stored value for the brief's `CONFIRMED` (display label "Confirmed"), and adding only `notification_pending` and `sent_to_client`. Renaming an enum value that dozens of queries, tests and the invoice flow depend on is a breaking change with no customer benefit.
* **D2 Historical keys.** Recommend: keep all licence tables and rows read-only, no deletion, until the client states a retention period.
* **D3 Product availability.** With no key stock, recommend availability is set by an admin (`availability` field already exists) and `stockQuantity` is ignored for sellability.
* **D4 Guest checkout.** It does **not** exist today (every order needs a verified account). The brief says to preserve it "where available"; recommend leaving it out of this scope.

## 8. Proposed stages

1. Schema + state machine: new statuses, `ClientOrderDelivery`/attempts, `externalReference`, `OrderNote`, migrations. Decouple checkout from key reservation.
2. Integration service + mock adapter + outbox job + admin retry + tests.
3. Admin order management and customer tracking.
4. Remove key reveal/display/auto-fulfilment (410, legacy preserved).
5. SEO URL architecture, redirects, metadata, structured data.
6. PayPal provider; Stripe env aliases; checkout field additions.
7. Scalability changes + k6 scripts + infra doc; security review; final report.

Each stage ends with typecheck, unit and integration runs. Nothing is deployed or pushed.

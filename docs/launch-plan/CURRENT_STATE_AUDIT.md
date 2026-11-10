> **History, not current status.** Superseded by [docs/LAUNCH-ROADMAP.md](LAUNCH-ROADMAP.md); verified state and the prioritized list live there.

# LicenseHub — Current State Audit

Audit date: **2026-11-05**. Method: source review of the whole repository, live runs of every automated check, and a
browser walk-through against a local PostgreSQL with seeded data. No application source file was changed.

Companion documents in this folder: [MASTER_ROADMAP](MASTER_ROADMAP.md) · [CUSTOMER_JOURNEY](CUSTOMER_JOURNEY.md) ·
[ADMIN_OPERATIONS](ADMIN_OPERATIONS.md) · [PRODUCTION_READINESS](PRODUCTION_READINESS.md) ·
[IMPLEMENTATION_BACKLOG](IMPLEMENTATION_BACKLOG.md) · [LAUNCH_CHECKLIST](LAUNCH_CHECKLIST.md)

---

## 1. Executive summary

LicenseHub's **back end is far ahead of its front end**. The commerce core (orders, reservations, payments, webhooks,
fulfilment, refunds, licence encryption, admin RBAC + MFA + audit) is unusually well engineered, transaction-safe and
backed by 729 passing tests. But **a customer cannot buy anything today**:

- the storefront basket lives only in browser `localStorage` and is never sent to the server cart;
- the checkout page is a read-only summary with a permanently disabled "Place order" button;
- the only payment provider is a development fake that is refused in production;
- no email of any kind is delivered in production (no order confirmation, no licence delivery, no password reset);
- tax rules, legal pages and company details are absent.

In short: **the engine is built and tested; the car has no steering wheel, no fuel and no licence plate.** The
fastest path to launch is wiring the existing APIs into a real checkout, integrating one payment provider and one
email provider, adding a small set of background jobs and operational alerts, and closing the business/legal gaps.
A rebuild is **not** warranted.

### Corrections to the brief's assumptions

| Brief said | Actually found |
| --- | --- |
| Database is SQLite | The live application (`licensehub-demo/`) uses **PostgreSQL** (`@prisma/adapter-pg`, 17 migrations, `FOR UPDATE SKIP LOCKED`). SQLite exists only in an abandoned scaffold at the repository root (see §2). The SQLite-vs-PostgreSQL decision is already made correctly. |
| ~33 demo products | 56 products in the dev database: 54 *reference* listings (not sellable) + 2 *commercial* "browser test" fixtures. The storefront lists 51. |
| 310 unit / 330 integration tests | **329 unit / 400 integration**, all passing today (see §4). |
| Cancellation & refunds "under development" | Implemented server-side and tested (customer cancel of unpaid orders; admin refunds with a ledger). **Uncommitted** in git. Customer self-service refund request does not exist. |

---

## 2. Repository layout and source-control state

| Path | What it is | Status |
| --- | --- | --- |
| `testtest/` (root) | An early scaffold: Next 16 + Prisma **SQLite** (`dev.db`), models `User`, `Reseller`, `LicenseKey`, `Invoice`… 65 source files, create-next-app README. | **Abandoned / misleading.** Not the product. Recommend archiving it so no one deploys or edits the wrong app. |
| `testtest/licensehub-demo/` | **The real application**, its own git repository. | Active. |
| `testtest/base-wt/` | Empty folder containing only a `node_modules` symlink. | Leftover; delete. |
| `licensehub-demo/afecrlf=false diff --numstat`, `licensehub-demo/e diff --numstat"` | Stray files created by mistyped shell commands. | Delete. |

**Git state of `licensehub-demo` (critical process risk):**

- `main` is at `de56152` with **98 uncommitted changes**, including the whole refund ledger, order cancellation, admin
  invitations/MFA/password reset, and **3 untracked migrations** (`20261107…admin_lifecycle`, `20261108…refunds`,
  `20261109…refund_line_integrity`). None of this is backed up to the remote.
- `origin/audit/final-delivery-review` holds 6 commits (`2bc87c9`…`d29ea8c`) including **code fixes** (`da5acd8`,
  `6c900e3`: trusted-proxy rate-limit identity, build without `DATABASE_URL`, `robots.txt`/`sitemap.xml`, catalogue
  caching, clean-checkout typecheck). That branch forked from `8a5e0a3` and was **never merged** into `main`. The fixes
  it describes as "done" are **not present** in the working tree (verified: `/robots.txt` and `/sitemap.xml` return 404;
  `rateLimit.ts` still trusts the first `X-Forwarded-For` hop).

---

## 3. Architecture (as built)

```
Browser ──► Next.js 16 App Router (cacheComponents, PPR)
              ├─ (store) pages ── client providers: basket / wishlist / compare (localStorage)
              ├─ admin/(console) pages ── server components, guard(permission)
              ├─ proxy.ts ── optimistic admin-cookie redirect (not authorization)
              └─ app/api/** route files ──► services/*Handlers (route(): origin check, auth, RBAC, rate limit, body parse)
                                              └─► repositories/* (Prisma, transactions, row locks)
                                                    └─► PostgreSQL
                                              └─► commerce/* pure domain rules (state machines, money, tax, refunds)
```

Strong points: strict layering enforced by `architecture.test.ts`; pure domain modules with explicit state machines
(`commerce/status.ts`); every write path audited; secrets redacted from logs.

Data model (36 models). Key ones: `ProductFamily`/`ProductVariant`/`VariantPrice`, `Supplier`/`SupplierProduct`/
`SupplierCost`/`SupplierAvailability`, `Customer`/`AuthSession`/tokens, `AdminUser`/`AdminAuditLog`/MFA tables,
`Cart`/`CartItem`, `Order`/`OrderItem`/`OrderStatusEvent`, `Payment`/`PaymentWebhookEvent`/`Refund`,
`LicenceBatch`/`LicenceInventory`/`LicenceAssignment`/`LicenceAccessLog`/`FulfilmentEvent`, `RateLimitBucket`.
**Absent:** invoice / credit note, discount / coupon, support ticket, dispute / chargeback, replacement, notification
outbox, scheduled-job ledger.

---

## 4. Verification run (2026-11-05, Windows 10, Node 25.8.2)

| Check | Result |
| --- | --- |
| `npm run typecheck` | **Pass** (0 errors) |
| `npm run lint` | **Pass** (0 problems) |
| `npm run catalogue:test` (unit) | **Pass 329 / 329** (5.6 s) |
| `npm run test:integration` (real PostgreSQL, throw-away DB per file) | **Pass 400 / 400** (231 s) |
| `npm run build` | **Pass** with `DATABASE_URL` from `.env.local`. Build *without* `DATABASE_URL`: NEEDS VERIFICATION (fix is on the unmerged branch). |
| `npm run db:dev` | Starts embedded PostgreSQL 18; 17 migrations, none pending. |
| Browser walk-through | See §6. |

Tests are integration-heavy and genuinely exercise concurrency, idempotency, replay and RBAC. **There are no browser
(E2E) tests** and no CI pipeline, so nothing proves the customer journey end to end.

---

## 5. Feature status matrix

Legend: **Impl** implemented · **Func** functional · **Integ** integrated end-to-end · **Test** automated tests ·
**Browser** verified in a browser this audit · **Prod** production-ready.

### 5.1 Customer-facing

| Feature | Impl | Func | Integ | Test | Browser | Prod | Status | What is missing |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Homepage, hero, shelves | Yes | Yes | Yes | Unit | Yes | Partly | **COMPLETE** (demo content) | Hero text clipped at ~800 px width; legal/company footer empty. |
| Catalogue listing, filters, sort, pagination | Yes | Yes | Yes | Yes | Yes | Partly | **COMPLETE** | Test fixtures (“Test Publisher”, “Test Category”) appear in public filters in dev DB; seeding hygiene needed. |
| Search (header) | Yes | Yes | Yes | Partial | No | ? | **NEEDS VERIFICATION** | Not exercised in browser. |
| Product detail, variants, licence info | Yes | Yes | Yes | Yes | Partial | Partly | **COMPLETE** | Unknown slugs return HTTP **200** in dev (soft 404) — verify in prod build. |
| Publisher / category pages | Yes | Yes | Yes | Yes | No | ? | **NEEDS VERIFICATION** | |
| Wishlist, compare | Yes | Yes | Local only | Yes | No | OK | **COMPLETE** (device-local by design) | |
| Basket (UI) | Yes | Yes | **No** | Yes | Yes | No | **PARTIALLY COMPLETE** | `localStorage` only (`licensehub-basket-v1`); never calls `/api/cart`. Shows “Add” on products even while server-side commerce is disabled. |
| Server cart API | Yes | Yes | **No UI** | Yes | API | Partly | **PARTIALLY COMPLETE** | Unused by the storefront. Guest→customer merge exists server-side. |
| Checkout | Summary only | No | No | No | Yes | No | **NOT STARTED** (UI) | Disabled “Place order”; no address form, no tax display, no terms/withdrawal consent, no payment redirect, no return/confirmation page. |
| Order creation API | Yes | Yes | No UI | Yes | No | Partly | **PARTIALLY COMPLETE** | Needs checkout UI and tax rules. |
| Payment start + hosted-page redirect | Yes | Fake only | No UI | Yes | No | No | **BLOCKED** | Real provider. |
| Order confirmation page | No | – | – | – | – | No | **NOT STARTED** | |
| Customer registration / login / logout | Yes | Yes | Yes | Yes | No | Partly | **NEEDS VERIFICATION** (browser) | Verification + reset emails not delivered in production. |
| Email verification, password reset | Yes | Dev outbox only | Partly | Yes | No | No | **BLOCKED** | Email provider. |
| Account: profile, addresses, password | Yes | Yes | Yes | Yes | No | Partly | **NEEDS VERIFICATION** | No account deletion / data export. |
| Account: order history | Yes | Yes | Yes | Yes | No | Partly | **NEEDS VERIFICATION** | Shows refund state. No invoice download. |
| Account: licence reveal | Yes | Yes | Yes | Yes | No | Partly | **NEEDS VERIFICATION** | Works only for orders created by fixtures today; no “licence library” across orders; no email delivery. |
| Customer cancel (unpaid order) | Yes | Yes | Yes | Yes | No | Partly | **COMPLETE** (server + UI), uncommitted | |
| Customer refund request | No | – | – | – | – | – | **NOT STARTED** | UI says “contact support” but no support channel exists. |
| Invoices / receipts | No | – | – | – | – | – | **NOT STARTED** | No model, no numbering, no PDF. |
| Support / contact | Static help page | – | – | – | Yes | No | **NOT STARTED** | `/contact` 404; `site.company.supportEmail` is null. |
| Legal pages | No | – | – | – | Yes (404) | No | **NOT STARTED** | `/terms`, `/privacy`, `/refund-policy` all 404. |
| SEO: robots, sitemap | No (on main) | – | – | – | 404 | No | **PARTIALLY COMPLETE** | Built on the unmerged audit branch. |

### 5.2 Commerce, inventory, fulfilment (server)

| Capability | Status | Evidence / gap |
| --- | --- | --- |
| Order state machines (order / payment / fulfilment / licence) | **COMPLETE** | `commerce/status.ts`; exhaustive transition tests. |
| Prices and totals from DB only; snapshots on order lines | **COMPLETE** | `createOrderFromCart`; amount never accepted from client. |
| Atomic reservation at order creation | **COMPLETE** | `reserveInTransaction` — `FOR UPDATE SKIP LOCKED`, all-or-nothing. |
| Double-sell prevention | **COMPLETE** | SKIP LOCKED + `LicenceAssignment.inventoryId` UNIQUE. |
| Duplicate key import prevention | **COMPLETE** | HMAC fingerprint UNIQUE (`keyFingerprint`). |
| Payment idempotency | **COMPLETE** | `<orderId>:<Idempotency-Key>`; one open payment per order. |
| Webhook signature + replay ledger | **COMPLETE** (pattern) | `(provider, eventId)` unique; mismatches remembered as rejected. Proven only with the fake provider. |
| Auto-fulfil on `payment.paid` (also on duplicate delivery) | **COMPLETE** | `processEventAndFulfil`. |
| Hold extension on payment start | **COMPLETE** | `lockAndCheckHold` + `extendHold`. |
| Expired-reservation sweep | **PARTIALLY COMPLETE** | `releaseExpiredReservations` exists but is **never scheduled**. Mitigated because reserve also picks lapsed holds, but stock counts and admin views drift. |
| Abandoned `payment_pending` orders | **NOT STARTED** | No expiry, no reconciliation; `retrievePayment()` is never called. |
| Late `payment.paid` after order failed | **PARTIALLY COMPLETE** | Event is *ignored* (state machine refuses) — money can be captured with no order and **no alert or auto-refund**. |
| Fulfilment failure recovery | **PARTIALLY COMPLETE** | Order marked `fulfilment=failed`; `POST /api/fulfilment` retries, but **no admin UI button and no alert**. |
| Secure delivery | **PARTIALLY COMPLETE** | AES-256-GCM at rest, owner-only rate-limited reveal with access log. No delivery email/notification. |
| Licence encryption key management | **PARTIALLY COMPLETE** | One `ENCRYPTION_KEY` for both encryption and fingerprint HMAC; no rotation, no escrow. |
| Refund ledger (full/partial/line), retries, revealed-key policy | **COMPLETE** server-side, uncommitted | Real provider needed to move money. |
| Admin order cancel | **COMPLETE**, uncommitted | |
| Tax engine | **PARTIALLY COMPLETE** | Engine exists, no rules (`TAX_RULES_JSON` unset → commerce auto-disabled). Every product `taxClass = unknown`. |
| Discounts / coupons | **NOT STARTED** | `Order.discountCents` always 0. |
| Guest checkout | **NOT STARTED** | Orders require a signed-in customer (business decision pending). |
| Disputes / chargebacks | **NOT STARTED** | |
| Defective-key replacement | **NOT STARTED** | |

### 5.3 Admin

| Area | Status | Notes |
| --- | --- | --- |
| Admin auth, RBAC (`admin`, `super_admin`), TOTP MFA, recovery codes, invitations, sessions | **COMPLETE** (server), browser **NEEDS VERIFICATION** | Invitation/reset emails need email provider (manual link hand-over works). |
| Products, families, publishers, categories, subcategories, CRUD + lifecycle (promote/demote/duplicate) | **COMPLETE** | API verified this audit. |
| Bulk product import (CSV/XLSX) with history + rollback | **COMPLETE** | |
| Pricing, availability | **COMPLETE** (single price per variant/currency) | No scheduled prices, no sale prices, no discounts. |
| Suppliers, mappings, costs | **COMPLETE** | |
| Licence import (batches, provenance, cost), detail, disable | **COMPLETE** | |
| Stock levels + low-stock alerts (dashboard panel) | **PARTIALLY COMPLETE** | Shown on dashboard only; no email/notification. |
| Orders list/detail, payments list, refunds panel, cancel | **COMPLETE** (uncommitted) | No fulfilment-retry button; no manual "resend licence". |
| Customers list/detail/suspend | **COMPLETE** | No impersonation (fine), no GDPR export/delete. |
| Audit log | **COMPLETE** | Append-only by convention; DB role can still delete. |
| Configuration page | **COMPLETE** | Correctly reports commerce disabled + reasons. |
| Reports (sales over time, margin, inventory valuation, CSV export) | **NOT STARTED** | Dashboard has counts + paid revenue only. |
| Inventory reconciliation | **NOT STARTED** | |

### 5.4 Platform

| Area | Status |
| --- | --- |
| Security headers | **PARTIALLY COMPLETE** — HSTS, XFO, nosniff, referrer; **no CSP**. |
| CSRF | **COMPLETE** — strict Origin check against `NEXT_PUBLIC_SITE_URL` (verified: a mismatched origin is refused). |
| Rate limiting | **PARTIALLY COMPLETE** — DB-backed; identity spoofable via `X-Forwarded-For` on `main`; verify-email/resend not covered. |
| Logging | **PARTIALLY COMPLETE** — structured JSON with redaction, to `console.error` only. No error monitoring, no alerting. |
| Health check | **NOT STARTED** (`/api/health` 404). |
| CI/CD | **NOT STARTED** — no `.github/`, no pipeline. |
| Deployment config | **NOT STARTED** — no Dockerfile/host config, no migration-on-deploy procedure. |
| Backups / DR | **NOT STARTED** (documented as required). |
| Background jobs / scheduler | **NOT STARTED**. |

---

## 6. Browser walk-through findings (2026-11-05)

Run against `next dev` on port 3100 with the seeded dev database.

1. Home renders; hero headline is cut off on the left at an ~800 px viewport.
2. `/products` → 51 products, 49 “Reference listing · Not yet available to order”. Filter `availability=orderable`
   returns 2 “(browser test)” fixtures from “Test Publisher”.
3. Added “Windows 11 Pro (browser test)” to the basket → `/checkout` shows the summary, **“Place order” disabled**, copy:
   “Online ordering is not open yet”. Only storage key: `licensehub-basket-v1`.
4. `/terms`, `/privacy`, `/refund-policy`, `/contact`, `/robots.txt`, `/sitemap.xml`, `/api/health` → **404**.
   `/products/does-not-exist` → **200** (soft 404; check in a production build).
5. `/admin` → 307 to `/admin/login`. Admin sign-in from `localhost:3100` was refused with `origin_not_allowed` because
   `NEXT_PUBLIC_SITE_URL` is `localhost:3000` — the CSRF guard works, and it is also an easy deployment foot-gun.
6. Admin API as a super administrator (local test account): dashboard reports **commerce requested but disabled**
   (`TAX_RULES_JSON is not set`), payment provider `fake` (“not_connected”), email `development_outbox`; 6 orders,
   **0 payments**, 3 fulfilled orders (fixture-seeded directly, not via payment), 14 keys (6 available, 6 assigned,
   2 delivered).
7. Admin console **pages** were not walked in the browser (origin mismatch on the alternate port) — NEEDS VERIFICATION.

---

## 7. Architectural weaknesses (ranked)

1. **Front end not wired to the commerce back end** (basket, checkout, confirmation). Largest single gap.
2. **No background job runner** → expired holds, abandoned payments, reconciliation, retries, alerts and email
   retries have nowhere to run.
3. **No notification layer** (email outbox + templates + admin alerts).
4. **Late/edge payment outcomes are silent** (captured money with a failed order; fulfilment failure) — need an
   "exceptions" queue for the operator.
5. **Source-control divergence** (uncommitted work + unmerged fix branch).
6. **Edge security** (CSP, trusted proxy, WAF/bot protection, card-testing controls) not yet in place.
7. **Business data model gaps**: invoices/credit notes, discounts, support tickets, disputes, replacements.

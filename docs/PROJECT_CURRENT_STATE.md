# LicenseHub: current state of the project

Audited 2026-11-10 against `main` at `58396b3`; updated the same day with the changes and test results of this session (section 21). Every conclusion below names the code, test or
configuration it rests on. Where this file and an older document disagree, the code wins; `docs/LAUNCH-ROADMAP.md` stays the short list of
launch blockers, and `docs/NEXT_DEVELOPMENT_PHASES.md` is the prioritised work plan built from this audit.

Status words used throughout:

| Word | Meaning |
|---|---|
| **COMPLETE** | Implemented and exercised by automated tests that ran in this audit. Not the same as "proven in production". |
| **PARTIAL** | Implemented, but an important part is missing. |
| **UNTESTED** | Implemented; not exercised in a way that proves it works (typically: needs a real external service). |
| **BLOCKED** | Cannot progress without a credential, an external service or a business decision. |
| **MISSING** | Not implemented. |
| **BROKEN** | Implemented and malfunctioning. None was found in this audit. |

---

## 1. Executive summary

LicenseHub is a well-built, test-heavy Next.js 16 / PostgreSQL application whose **engineering core is close to launch quality but whose
commercial content does not exist yet**.

* **Strong:** order and payment state machine, Stripe adapter (hosted Checkout, signed webhooks, idempotent refunds, provider cases for
  refunds and disputes made outside LicenseHub), encrypted licence-key inventory with owner-only reveal, admin RBAC with MFA, audit log,
  rate limits, job runner and transactional email outbox. 394 unit tests and the full PostgreSQL integration suite pass (section 17).
* **Not proven:** nothing has ever run against a real Stripe account, a real SMTP provider, a hosted deployment or a production database.
* **Commercially empty:** the catalogue holds 54 reference products with **no prices and nothing purchasable**; Antivirus, VPN and Utility
  have no catalogue records at all. No supplier is integrated. Legal text is placeholder. These need the owner, not code.
* **No defect was found that loses money, leaks a key or bypasses authorisation.** The gaps found are operational (things that still need a
  person with database access) and notification gaps; the first of them are closed in this session (section 21).

**Git:** `main` = `origin/main` = `58396b3` (the remote-tracking reflog records "update by push"). The brief's "16 commits ahead, nothing pushed"
is out of date: those commits are on GitHub. Whether CI passed on them could not be checked from here (no `gh` CLI). An untracked file named
`h origin main` (11.8 KB of `git show --stat` output, most likely `git push origin main` typed into a pager) is in the working tree; it was left
untouched and is not committed.

## 2. Architecture

| Layer | Where | Notes |
|---|---|---|
| Framework | Next.js 16.4 (App Router, Cache Components, partial prefetching), React 19.3, TypeScript, Tailwind 4 | `next.config.ts`; `src/proxy.ts` is Next 16's renamed middleware (admin cookie gate + one legacy redirect) |
| Database | PostgreSQL via Prisma 7 + `@prisma/adapter-pg` | `prisma/schema.prisma` (1,344 lines, 52 models, 26 migrations) |
| Storefront | `src/app/(store)/*` (23 pages) | reads only PostgreSQL through `src/server/repositories/storefrontCatalogue.ts` |
| Admin console | `src/app/admin/(console)/*` (48 pages) | every page calls `guard(permission)` (`src/app/admin/(console)/_lib/guard.tsx`) |
| API | `src/app/api/*` (~120 route files) | thin files; logic in `src/server/services/handlers.ts`, `authHandlers.ts`, `supportHandlers.ts`, `src/server/admin/api.ts` |
| Domain | `src/server/commerce/*` | pure state machines and rules (order, payment, refund, coupon, tax, licence, money) |
| Persistence | `src/server/repositories/*` | every multi-row change in one transaction, usually under `lockOrder` |
| Providers | `src/server/commerce/providers/{stripe,fake}.ts`, `src/server/mail/{smtp,transport}.ts` | Stripe over `fetch` (no SDK); SMTP via nodemailer 10 |
| Jobs | `src/server/jobs/*`, endpoint `src/app/api/internal/jobs/[name]/route.ts` | no in-process timers; an external scheduler calls the endpoint with `JOBS_SECRET` |
| Catalogue pipeline | `scripts/catalogue/*`, `data/catalogue/approved/*.json` | import → validate → diff → approve → `npm run db:seed` |
| Tests | `*.test.ts` (node:test, no DB), `*.integration.ts` (real PostgreSQL per file), `e2e/*.mjs` (CDP browser driver) | `src/server/testing/testdb.ts` |

The layering is enforced by `src/server/architecture.test.ts` (no database access from route files; every admin route declares a permission).

## 3. Completed features (COMPLETE: implemented and passing automated tests in this audit)

| Feature | Evidence |
|---|---|
| Customer registration, sign-in/out, email verification, password reset, password change | `src/server/services/authHandlers.ts`, `services/auth.integration.ts`, `authRateLimits.integration.ts` |
| Sessions: hashed tokens, `__Host-` HttpOnly cookies, SameSite Lax (customer) / Strict (admin), idle + absolute expiry | `src/server/auth/{session,cookies}.ts` |
| Admin RBAC with per-action permissions, MFA (TOTP + recovery codes), invitations, session management | `src/server/auth/{permissions,mfa,adminAccount}.ts`, `admin/admin.integration.ts` |
| Admin audit log (append-only by trigger) | `repositories/adminAudit.ts`, migration `20261028000000_admin_audit` |
| PostgreSQL rate limits (20 named limiters, configurable, cannot be disabled) | `src/server/rateLimit.ts`, `.env.example` `RATE_LIMITS` |
| Origin check on state-changing requests (CSRF) | `src/server/commerce/http.ts` |
| Server cart, merge on sign-in, price-change and stock checks | `repositories/{carts,cartMerge}.ts`, `carts.integration.ts`, `cartMerge.integration.ts` |
| Checkout with consent snapshot, tax from `TAX_RULES_JSON`, order creation, abuse limits | `services/checkout.integration.ts`, `preCheckout.integration.ts`, `orderCreationAbuse.integration.ts` |
| Payment start, idempotency, key hold, stale-payment settlement | `repositories/payments.ts`, `paymentStart.integration.ts`, `jobs/settleStalePayments.ts` |
| Webhook processing: dedupe on (provider, event id), amount/currency/reference validation, late capture → automatic refund + critical exception | `repositories/payments.ts` `processProviderEvent`, `stripe.integration.ts`, `stripeRecovery.integration.ts` |
| Refund ledger: partial/full, idempotent, provider-confirmed only, revealed-key policy | `repositories/refunds.ts`, `refunds.integration.ts`, `refundApproval.integration.ts` |
| Provider cases (refunds/disputes made outside LicenseHub) with refund hold and audited release | `repositories/providerCases.ts`, `providerCases.integration.ts` |
| Licence inventory: AES-256-GCM at rest, fingerprint dedupe, reservation with `FOR UPDATE`, fulfilment, owner-only audited reveal | `repositories/{licences,customerLicences,reservations}.ts`, `licences.integration.ts`, `fulfilment.integration.ts` |
| Licence import CSV **and XLSX**, batches with provenance and acquisition cost | `src/server/admin/{licenceImport,xlsx}.ts`, `licenceImportXlsx.test.ts`, `adminLicences.integration.ts` |
| Customer licence reports → admin replace / invalidate / decline | `repositories/licenceReports.ts`, `licenceReports.integration.ts` |
| Coupons (percent/fixed, limits, first-order snapshot, concurrency-safe redemption) | `commerce/coupon.ts`, `coupons.integration.ts` |
| Support tickets and customer refund requests | `repositories/support.ts`, `support.integration.ts` |
| Invoices (gap-free numbering in the payment transaction, PDF) | `repositories/business.ts`, `invoices/pdf.ts`, `invoices.integration.ts` |
| Order cancellation (customer and admin), lifecycle safety nets | `cancellation.integration.ts`, `jobs/lifecycle.integration.ts` |
| Product import with rollback | `repositories/adminProductImport.ts`, `adminProductImport.integration.ts` |
| Configurable low-stock threshold (per product, default in Business settings) | `components/admin/ProductForms.tsx:121`, `SettingsForm.tsx:51`, dashboard "Inventory alerts" |
| Launch-readiness checklist (presence only) | `src/server/admin/readiness.ts`, Admin > Configuration |
| Health endpoint | `src/server/services/health.ts`, `/api/health` |

## 4. Partially completed features

| Feature | What works | What is missing | Next action |
|---|---|---|---|
| **Primary navigation** | Exact required order (Windows, Office, Microsoft 365, Antivirus, VPN, Server, CAD, Autodesk, Utility, Bundles) in `src/lib/navigation.config.ts`; items with a catalogue slug link to the product page, others become a search link flagged `listed:false` (`src/lib/navigation.ts`). Promo tile shows a price only if the record has one. All 13 configured slugs exist in `data/catalogue/approved/products.json`. | The menu *structure* is a TypeScript file, not database rows; editing it needs a deploy. Antivirus, VPN, Utility and most Office/Server/CAD/Bundles entries have **no catalogue record** and lead to search results that are empty today. | Blocked on B7 (real products). Moving menus into the database is P3 and only worth doing once merchandising changes often. |
| **Catalogue content** | 54 reference products in 6 categories (`windows` 18, `operating-systems` 1, `productivity` 7, `design-creative` 8, `design-engineering` 9, `developer-tools` 11); full descriptions, sourced. | **No prices, no stock, nothing purchasable.** No Antivirus, VPN, Utility categories. | B7: supplier authorisations, prices, stock. Never fabricate. |
| **Product images** | Image URLs with an "authorised" flag arrive through product import; unverified images are treated as such (`adminCatalogue.ts:418`). | No upload or edit in the admin product page (refused by name in `src/server/admin/parse.ts:149`). | P2 once an image host is chosen. |
| **Delivery types** | One mechanism: an encrypted key per unit, revealed in Account > Orders. | No account-credential, download-link, supplier-delivered or manual delivery. A `bundle` product holds **one** key per unit, so a bundle of two products cannot deliver two keys. | Business decision D-07 (how bundles and non-key products are delivered) before building. |
| **Supplier management** | Admin CRUD for suppliers, supplier SKUs mapped to variants, cost history, availability history (`repositories/adminSupply.ts`, `/admin/suppliers`, `/admin/supplier-mappings`). Resale is authorised only through an active supplier with a confirmed agreement (`commerce/supplier.ts`). | **No supplier API integration** (no code calls a supplier), no inventory sync, no automated supplier delivery, no margin reporting (costs are recorded but no report uses them). | Blocked on supplier choice (B7). Margin report is P3 and independent. |
| **Licence batches** | Batch list/detail with provenance; per-key disable (`/api/admin/licences/[id]/disable`). | ~~No bulk withdrawal of a bad batch~~ → **added in this session** (section 21). | Done. |
| **Email notifications** | Outbox with retries and backoff (8 attempts, then `dead`); templates: licence ready, fulfilment delayed, payment failed, late-payment refund, support reply, refund request decided, provider-case alert; auth emails on a separate path. | No admin email for new tickets, licence reports or low stock. (Refund-completed email and dead-letter recovery were **added this session**, section 21.) | See Phase 4/5 in the roadmap. |
| **Admin product management** | Create, edit, duplicate, promote/demote, price, availability, own-stock, import + rollback. | Images (above), variant management is per-product only. | P2. |
| **Content-Security-Policy** | Other security headers set in `next.config.ts`. | No CSP (deliberate, see `docs/LAUNCH-ROADMAP.md` T4). | T4: report-only first. |
| **Password policy** | Length and common rules (`src/server/auth/policy.ts`). | No breached-password check. | Needs owner approval for third-party lookup (B11). |

## 5. Untested features (implemented, not proven)

| Feature | Why untested | What proves it |
|---|---|---|
| Stripe Checkout, webhooks, refunds, disputes **against Stripe** | Only exercised with a recorded-response fake `fetch` (`providers/stripe.test.ts`, `services/stripe.integration.ts`). No Stripe account available. | Stripe test-mode run on staging: pay, decline, 3-D Secure, expire, refund, webhook replay, Dashboard refund, test dispute. |
| SMTP delivery | `mail/smtp.test.ts` uses a stub transport. | A real provider with SPF/DKIM/DMARC; send each template to a test inbox. |
| Admin MFA in a browser on a production build | `next dev` does not require it; integration-tested only. | One sign-in against `next start` on staging. |
| Browser journeys on the production build | The fake provider is refused in production by design, so `e2e/*` runs on `next dev`. | Staging with Stripe test mode. |
| Scheduler | `/api/internal/jobs/*` accepts POST and GET (Vercel Cron); no host is configured; there is no `vercel.json`. | Host chosen (B6), scheduler configured, Admin > Jobs shows runs. |
| Concurrency at scale (K2: 200 buyers / 50 keys) | Smaller races pass in integration tests. | T5 load test. |
| Accessibility, non-Chromium browsers | Not run. | axe/manual audit; Firefox/Safari smoke. |

## 6. Missing features

| Feature | Notes | Blocked? |
|---|---|---|
| Guest checkout | Every order needs an account. | Scope decision (B10) |
| Customer data export / account deletion | Needed by most privacy regimes. Mechanics can be built; retention rules are legal (B5). | Partly |
| Image upload/management in admin | See section 4. | Image host |
| Supplier API integrations, inventory sync | No supplier chosen. | B7 |
| Margin / cost reporting | Costs recorded on `SupplierCost` and `LicenceBatch.acquisitionCostCents`; unused by `repositories/reports.ts`. | No |
| Refund-completed customer email; admin alerts for new tickets, licence reports, low stock | See section 15. | No |
| Licence expiry handling for subscription keys | `LicenceType.subscription` + `termMonths` exist; nothing acts on expiry. | Business rule needed |
| Multi-currency | Storefront joins only EUR prices (`storefrontCatalogue.ts:52`); prices display as EUR (`src/lib/format.ts:45`). Other currencies can be stored but never sold. | Business decision |
| Least-privilege database role | **Script and proof added this session** (`prisma/roles.sql`, section 21); not yet applied to any hosted database. | B6 to apply |
| CI browser job | `.github/workflows/ci.yml` has typecheck, lint, unit, integration, build; no e2e. | No (T6) |
| Error monitoring / alerting integration | Structured JSON logs (`src/server/logger.ts`), `/api/health`; nothing ships them anywhere. | Host (B6) |

## 7. Broken functionality

None found. All suites that were run passed (section 17), and no reviewed code path produced a wrong result on inspection. This is a statement
about what was checked, not a guarantee: the external integrations in section 5 have never run for real.

## 8. Security findings

Reviewed: authentication, sessions, RBAC, IDOR on orders/licences/invoices/tickets, CSRF, XSS, SQL injection, uploads, webhooks, secrets,
logging, licence-key confidentiality.

| # | Finding | Severity | Evidence | Action |
|---|---|---|---|---|
| S1 | Ownership checks are enforced in the query itself (e.g. licence reveal joins assignment → order item → order → `customerId`), and "not yours" returns the same 404 as "does not exist"; refusals are logged. | Good | `repositories/customerLicences.ts:68-92`, `getPaymentForCustomer`, `getInvoiceDocument` | none |
| S2 | Every admin route declares `auth: "admin"` and a permission; a catch-all route authenticates before 404; an architecture test enforces it. | Good | `src/app/api/admin/[...path]/route.ts`, `src/server/architecture.test.ts` | none |
| S3 | No `$queryRawUnsafe`/`$executeRawUnsafe`/`Prisma.raw`; raw SQL uses tagged templates. No `dangerouslySetInnerHTML`. | Good | repository-wide search | none |
| S4 | Webhook signatures: HMAC-SHA256, constant-time compare, 300 s tolerance, body capped at 256 KB, connected-account events ignored, live/test mode cross-checked. | Good | `providers/stripe.ts:78-91,183,256` | none |
| S5 | Keys encrypted at rest; plaintext only in the reveal response; admin views masked; key never logged (verified by e2e S8/S9 historically and by `licences.integration.ts`). | Good | `commerce/security.ts`, `customerLicences.ts` | Key custody/rotation drill (T2/ops) |
| S6 | Uploads: JSON bodies capped at 16 KB by default; XLSX capped at 2 MB with a 20 MB per-part decompression limit (zip-bomb guard). | Good | `commerce/http.ts:57`, `admin/xlsx.ts:17-18,74,83` | none |
| S7 | **No Content-Security-Policy.** XSS impact is limited (React escaping, no raw HTML), but CSP is the defence in depth. | Medium | `next.config.ts` comment | T4 report-only → enforce |
| S8 | **Runtime DB role owns the tables** today: the trigger-based append-only audit log can be bypassed by `TRUNCATE`/`ALTER` from the app's own credentials. | Medium until applied | `prisma/roles.sql`, `src/server/db/roles.integration.ts` | Script and test **done this session**; apply on the host (B6) |
| S9 | No breached-password check. | Low | `src/server/auth/policy.ts` | B11 |
| S10 | `TRUSTED_PROXY_HOPS` must match the real topology or rate limits are either shared by everyone behind a proxy or forgeable. | Medium (config) | `.env.example` | Set on host (B6) |
| S11 | A dispute does not withdraw access to an already-delivered key (the provider case holds refunds only). Whether it should is a policy question. | Low | `repositories/providerCases.ts` header | Decision D-09 |
| S12 | Webhook body is read fully before the 256 KB check. A platform body limit should sit in front. | Low | `handlers.ts` webhook | Host/WAF config |

No secrets were found committed. `.env.local` exists locally (git-ignored) and was not read beyond confirming it sets `DATABASE_URL`.

## 9. Database and migration status

* 26 migrations, `20261026000000_init` → `20261118000000_licence_reports`, plus this session's (none: section 21's changes need no schema change).
* Every integration test file applies **all** migrations to an empty database (`src/server/testing/testdb.ts`), so the migration chain is
  exercised on every run. `docs/LAUNCH-ROADMAP.md` records a drift check (`prisma migrate diff` empty) on 2026-11-10.
* Integrity is also enforced in SQL (check constraints, triggers: `*_integrity*` migrations), not only in TypeScript.
* **Not verified:** that any hosted database exists, its backup/restore, or running `prisma migrate deploy` against it. No production
  database was touched in this audit.

## 10. Payment integration status

| Aspect | Status | Evidence |
|---|---|---|
| Provider abstraction, fake provider for development | COMPLETE | `commerce/payment.ts`, `providers/fake.ts` (refused when `NODE_ENV=production`) |
| Stripe Checkout adapter (create, retrieve, expire, refund, resolve refund/dispute objects) | COMPLETE in tests, **UNTESTED against Stripe** | `providers/stripe.ts`, `stripe.test.ts`, `stripe.integration.ts` |
| Idempotency: payment start (`orderId:clientKey`), webhooks (unique `(provider,eventId)`), refunds (Idempotency-Key + metadata lookup beyond Stripe's 24 h window) | COMPLETE | `repositories/payments.ts:38,267`, `stripe.ts:171-177` |
| Amount and currency validated on every event before any transition | COMPLETE | `commerce/payment.ts:231-233` |
| Lost provider reference recovered from signed metadata, with strict proof | COMPLETE | `bindProviderReference` |
| Late capture (paid after failed/cancelled): recorded, refunded, critical exception, customer emailed | COMPLETE | `processProviderEvent` |
| Disputes and Dashboard refunds: provider cases + refund hold | COMPLETE (no automatic access withdrawal; S11) | `providerCases.ts` |
| Reconciliation report against Stripe payouts | MISSING | needs a Stripe account to design against |
| Currency | EUR only in practice | section 6 |

Duplicate-charge, duplicate-refund and lost-payment scenarios reviewed: a second checkout for the same order is refused while one is open
(`beginPayment`); a refund retry reuses the Stripe idempotency key and, after 24 h, finds the earlier refund by `licensehub_refund_id`; a paid
event nobody holds raises a critical `payment_unmatched` exception and keeps answering 404 so Stripe retries. No unsafe path was found.

## 11. Inventory and fulfilment status

| Aspect | Status |
|---|---|
| Encrypted storage, fingerprint duplicate prevention | COMPLETE |
| CSV and XLSX import, batches, provenance, acquisition cost | COMPLETE (`licenceImportXlsx.test.ts`, `xlsx.test.ts`) |
| Reservation and assignment under row locks; no oversell in tested races | COMPLETE (K2 scale test open) |
| Automatic fulfilment on payment; admin retry on shortage (`POST /api/fulfilment`, button in `components/admin/OrderControls.tsx`) | COMPLETE |
| Replacement / invalidation from customer reports | COMPLETE |
| Low-stock threshold (configurable) and dashboard alert | COMPLETE; **no email alert** |
| Bulk withdrawal of a batch's unsold keys | **Added this session** |
| Inventory reconciliation job / invariant check in production | **Added this session**: hourly read-only `checkIntegrity` job (`src/server/jobs/checkIntegrity.ts`) raising critical exceptions; needs a scheduler (B6) |
| Subscription expiry | MISSING (rule needed) |
| Staging acceptance with ≥100 products and ≥1,000 keys | NOT DONE (needs staging) |

## 12. Supplier integration status

Infrastructure only: see section 4. Nothing talks to a supplier, and no supplier is named anywhere in the code or data. Do not describe
LicenseHub as "integrated" with any supplier.

## 13. Customer experience status

| Journey | Status |
|---|---|
| Register, verify email, sign in/out, forgot/reset password | COMPLETE (email delivery UNTESTED) |
| Browse, search, filter, sort, product pages, publishers, compare, wishlist | COMPLETE in code; content is reference-only, so nothing can be bought |
| Basket, coupons, checkout, return page | COMPLETE with the fake provider (e2e 124 + 29 checks historically; re-run status in section 17) |
| Orders, invoices, licence reveal, report a key | COMPLETE |
| Support tickets, refund requests | COMPLETE |
| Addresses, password change | COMPLETE |
| Data export / delete account | MISSING |
| Guest checkout | MISSING (scope) |
| Terms page | Says plainly that terms are not published while `src/lib/legal.ts` is placeholder |

## 14. Admin functionality status

Present and permission-guarded: dashboard, products (+ import/rollback), categories, subcategories, families, publishers, pricing,
availability, suppliers, supplier mappings, licences (+ import, batches, assignments), orders (+ cancel, invoice, fulfilment retry),
payments (+ refunds, refund retry), customers, coupons, support (+ refund and licence decisions), exceptions, provider cases, jobs, reports
(sales + CSV), settings, configuration/readiness, admin users and invitations, audit log.

Tasks that **still need direct database access or a developer** (candidates for admin features):

1. ~~Requeue an email that failed permanently~~ → **added this session**.
2. ~~Withdraw all unsold keys of a bad batch~~ → **added this session**.
3. Edit or upload product images.
4. Change navigation menu structure (code change).
5. Customer data export/erasure.
6. ~~Run an inventory invariant check~~ → **added this session** (hourly job; also callable on demand through the job endpoint).

## 15. Email and notification status

| Message | Status |
|---|---|
| Verification, password reset, admin invitation, admin reset | Implemented (separate token path, `src/server/auth/email.ts`) |
| Licence ready (doubles as order/payment confirmation) | Implemented |
| Fulfilment delayed, payment failed, late-payment refund | Implemented |
| Support reply, refund request decided | Implemented |
| Provider-case alert to `OPS_ALERT_EMAIL` | Implemented |
| Refund completed (provider confirmed) | **Added this session** |
| New ticket / licence report / low stock → admins | **MISSING** |
| Dead-letter visibility and retry | **Added this session** |
| Delivery tracking | Provider message id stored; no bounce/complaint webhook (provider-specific, B2) |
| Real delivery | **BLOCKED** on B2 (provider, domain, DNS, credentials) |

## 16. Deployment readiness

| Item | Status |
|---|---|
| Build | `npm run build` passes without `DATABASE_URL` (per `docs/LAUNCH-ROADMAP.md`; re-run in section 17) |
| Host | Not chosen. No `vercel.json`. If Vercel: the jobs run every minute, which needs a paid plan's cron; set `CRON_SECRET` = `JOBS_SECRET` (`docs/JOBS.md`). |
| Environment variables | Fully documented in `.env.example`; production refuses unsafe config (`commerce/config.ts`) |
| Production PostgreSQL, backups, restore drill | Not provisioned / not done (`docs/OPERATIONS.md` describes the drill) |
| Staging / production separation | Not set up |
| Monitoring | Logs are structured JSON; nothing collects them; `/api/health` exists |
| Commerce switch | `COMMERCE_ENABLED` must stay off until `docs/LAUNCH-ROADMAP.md` section 4 is satisfied |

## 17. Testing coverage and gaps

Run in this audit on Windows (Node 22, embedded PostgreSQL 18):

| Suite | Result |
|---|---|
| `npm run typecheck` | pass |
| `npm run lint` | pass |
| `npm run catalogue:test` (unit) | 394 / 394 (at `58396b3` and after this session) |
| `npm run test:integration` | 581 / 581 at `58396b3`; **598 / 598** after this session (see section 21), 0 skipped |
| `npm run build` | pass, 152 pages (after this session's changes) |
| `npm run e2e:checkout` | **124 / 124**, 0 skipped (`E2E_MIN_CHECKS=124`), Edge headless, `next dev --webpack`, isolated throw-away embedded PostgreSQL, fake provider |
| `npm run e2e:features` | **29 / 29**, same environment |
| HTTP smoke of this session's admin screens | batch page renders "Withdraw unsold keys"; withdraw 200 (3 withdrawn), repeat 200 (0), anonymous 401; exceptions page renders "Send again"; retry 200, repeat 409, exception resolved, one audit row |

Gaps: real Stripe and SMTP, production-build journeys, admin MFA in a browser, K2 load, accessibility, non-Chromium browsers, CI browser
job, mutation-style checks of admin write workflows in a browser.

## 18. External dependencies

Stripe account (test then live) with written acceptance of licence resale · SMTP provider and verified sending domain · hosting with a
scheduler · managed PostgreSQL with backups · secret storage for `ENCRYPTION_KEY`, `JOBS_SECRET`, Stripe and SMTP secrets · log/uptime
monitoring · suppliers with authorisation, prices and stock · legal counsel · tax adviser.

## 19. Unresolved business decisions

The full register with options and recommendations is in `docs/NEXT_DEVELOPMENT_PHASES.md`, "Decision register". Summary: payment provider
and resale acceptance (B1), email provider (B2), seller identity (B3), legal texts (B4), tax (B5), hosting/operations (B6), suppliers and
real catalogue (B7), refunds of revealed keys (B8), fraud caps (B9), launch scope incl. guest checkout (B10), breached-password lookup (B11),
plus new from this audit: bundle and non-key delivery (D-07), supported currencies (D-08), access after a dispute (D-09), subscription
expiry rule (D-10), warranty/replacement window (D-11).

## 20. Production blockers

Real customer payments must not be taken until **all** of these are true (consistent with `docs/LAUNCH-ROADMAP.md` section 4):

1. Real catalogue: authorised products, prices and licence stock (B7).
2. Stripe test-mode journey verified on staging, including webhook replay, refund, Dashboard refund and a test dispute (B1, T9).
3. Real email delivery verified for every template (B2).
4. Seller identity, approved legal texts, tax rules entered (B3–B5); readiness page shows nothing missing.
5. Host, scheduler, managed database, least-privilege role, backups and a restore drill that reveals a key with the production `ENCRYPTION_KEY` (B6, T2).
6. K2 load test passed; CSP at least report-only (T4, T5).
7. Admin MFA verified on the production build.
8. Owner sign-off with `docs/PRODUCTION-COMMERCE-CHECKLIST.md`.

## 21. Changes made in this session

All on `main`, local only (nothing pushed). Each commit was validated before it was made; the integration suite was re-run in full after
each group.

| Commit | Change | Proof |
|---|---|---|
| `fadbc65` | Dead-lettered email: `email_dead` exception (no recipient, no provider error text) and audited "Send again" (one more attempt) | 3 integration tests; HTTP smoke |
| `beb3e41` | Withdraw a bad licence batch's unsold keys in one audited step (`POST /api/admin/licence-batches/<id>/withdraw`) | 2 integration tests incl. a race with 4 concurrent reservations; HTTP smoke |
| `16cbb34` | Customer email when the provider **confirms** a refund (once per refund, same transaction as completion) | 2 refund integration tests |
| `42bfd16` | **Bug fix:** a sender whose 5-minute lease lapsed could mark a message another worker had taken over or delivered as dead (and raise a false exception) or overwrite that worker's claim. `markFailed` is now guarded by the claim's attempt count and returns `superseded` | 2 regression tests, shown to fail on the old code; concurrent admin retry test |
| `26cc9ff` | Tests: Stripe synchronous `succeeded` refund emails once (webhook redelivery adds nothing); `pending` and Stripe 5xx send nothing | 3 Stripe integration tests |
| `518e435` | Tests: batch withdrawal leaves assigned **and revealed** keys and live assignments untouched | shown to fail when the withdrawal is made to select sold keys |
| `9f97066` | This report, `docs/NEXT_DEVELOPMENT_PHASES.md`, `docs/LAUNCH-ROADMAP.md` corrections | |
| `3ecf7c0` | Least-privilege runtime role `prisma/roles.sql` (roadmap T2) | 4 integration tests: whole purchase path as the role; 12 forbidden statements refused (`42501`) |
| `aed9541` | Hourly read-only `checkIntegrity` job; invariants shared by tests and production (`repositories/integrity.ts`) | integration test; all existing invariant users re-run |

Verification requested by the owner, with the result:

1. **Failed-email recovery** cannot double-send through the retry: only a `dead` message can be retried (guarded update, so two
   simultaneous retries give 200 + 409 and one audit row); a retry gives one attempt, not a new retry cycle; a repeat failure is dead
   again with a new exception. Delivery remains at-least-once only in the documented crash window (the outbox id is passed as the
   provider message key). The lease-takeover defect above was found during this verification and fixed.
2. **Refund email** is queued only inside `completeRefund`, the single place a refund becomes `succeeded`, reached only on provider
   confirmation (signed `refund.succeeded`, a synchronous provider `succeeded`, or a provider-reported cumulative refund). Requested,
   processing, failed and unknown-outcome refunds send nothing. Idempotent through the order lock, the early return for an already
   succeeded refund, and the outbox dedupe key `refund-completed:<refundId>`.
3. **Batch withdrawal** touches only `available` keys: selected and updated with `status = 'available'` under `FOR UPDATE`, and the
   database trigger `LicenceInventory_lifecycle_guard` forbids any key that ever had an assignment from being `available` again.

Environment notes: the browser suites ran against a separate embedded PostgreSQL in a temporary directory on port 55441 (database
`licensehub_e2e_throwaway`), with every setting passed in the process environment; `.env.local` was checksummed before and after and is
unchanged; the development database was not touched; the server, database and data directory were removed afterwards.

## 22. Pre-staging phase (2026-11-10, uncommitted)

Reports: [STAGING-READINESS.md](STAGING-READINESS.md) (reconciliation, CI, Netlify checklist, decisions, blockers),
[SECURITY-AUDIT.md](SECURITY-AUDIT.md), [LOAD-TEST.md](LOAD-TEST.md). Summary of what changed in the status above:

| Area (section) | Now |
|---|---|
| Content-Security-Policy (S7) | Report-only on every route, reports to `/api/csp-report`; 0 reports on 9 public pages of the production build; not enforcing yet |
| Webhook body (S12) | Capped while reading (413 before buffering), tested with and without a declared length |
| Trusted proxy (S10) | Admin > Configuration shows whether the rate limiter's address matches Netlify's own client address |
| Admin MFA on a production build (section 5) | Verified locally on `next build` + `next start`, 21/21; still to do on Netlify over HTTPS |
| Data export (section 6) | `GET /api/customer/export` + "Download my data"; deletion still blocked on B5 |
| Concurrency at scale (section 5, K2) | 200 buyers / 50 keys and six more scenarios pass, three runs; in-process only (no HTTP) |
| CI (section 6) | `browser` and `load` jobs added; replayed locally; never run on GitHub yet |
| Deployment (section 16) | Netlify configuration exists in the working tree (written outside this audit, reviewed): four scheduled functions, pooled connections, env checker |

Test totals for the working tree: unit 419/419, integration 601/601, e2e 124/124 + 29/29, build 154 pages.

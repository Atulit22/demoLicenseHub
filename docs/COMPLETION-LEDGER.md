# Completion ledger (17 Nov 2026)

Three states only. **COMPLETE AND VERIFIED** means the item was actually run or inspected and the result is recorded here. **IMPLEMENTED BUT NOT VERIFIED**
means the code exists but the proof that it works in the real world has not been produced. **BLOCKED BY EXTERNAL INPUT** means it cannot move without an
account, credential, decision or document from the business owner or a third party.

**The project is not 100% complete and is not production-ready.** Every code requirement that can be finished and proven locally is. What remains is external:
real accounts and credentials, business and legal facts, genuine stock, and the staging and production deployments (which need your explicit permission).
Nothing was committed, pushed or deployed, and no live payment credential or real customer data was used.

## 1. COMPLETE AND VERIFIED (run on 16–17 Nov 2026, on a throw-away PostgreSQL, fake payment provider)

| Item | Evidence |
|---|---|
| TypeScript, ESLint | clean |
| Unit tests | 460 / 460 |
| Integration tests (real PostgreSQL, real handlers) | 639 / 639 |
| Production build | succeeds |
| Checkout browser suite (basket, tax, consent, orders, failed/declined/duplicate payments, price change, stock-out, key reveal, access control, admin views) | 124 / 124 |
| Features browser suite (coupons, invoices PDF, support, refund request decline, reports and CSV, settings, 390 px layouts) | 29 / 29 |
| Accessibility (axe-core WCAG 2.x A/AA, desktop and phone, public/customer/admin) | 39 / 39 pages clean, baseline empty |
| Administration browser suite (sign-out revokes session, roles, product create, image upload and rights approval, key import, expiry control, navigation edit and restore, monitoring pages, CSV, 404 behaviour) | 50 / 50 |
| Subscription expiry using supplier-confirmed dates (rule D-10): import columns, admin control, audited, expired keys never sold or assigned, customer display | 8 integration tests, 5 unit tests, 4 browser checks; the "never sold" test was proven able to fail by removing the guard |
| Unknown product slug answers HTTP 404 (not a soft 200) | all 56 seeded products checked over real HTTP on a production build: visible → 200, hidden → 404, 0 mismatches; 4 integration tests; 2 browser checks; proxy fails open when the database is down (checked) |
| Authorization and CSRF over HTTP: every API route × anonymous / customer / admin, foreign and missing Origin | 166 route/method pairs, no findings |
| Production-mode security probes | dev-only routes 404; jobs endpoint 401/503 closed; cookies `__Host-`, Secure, HttpOnly, SameSite=Strict; MFA gate `403 mfa_required`; login rate limit (customer 10, admin 4); no account enumeration on login/forgot; `X-Powered-By` removed |
| Migration `20261202000000_licence_expiry` | applied to a database that already held data; additive with rollback SQL |
| Image upload safety (type from bytes, no SVG, nosniff + sandbox CSP, unverified = not public, approval needs a separate permission) | integration + browser |
| Stripe webhook signature verification (HMAC, 5-minute tolerance, timing-safe), duplicate/concurrent delivery, amount/currency checks, expiry, late capture, refunds, disputes | integration tests with signed-event fixtures (not the real Stripe) |

## 2. IMPLEMENTED BUT NOT VERIFIED

| Item | What is missing |
|---|---|
| Stripe live and test integration | A real Stripe test account run (hosted checkout, real signed webhooks, 3-D Secure, provider refunds, disputes). Only the same logic against fixtures and the fake provider has run. |
| Postmark email delivery | A real send with SPF/DKIM/DMARC passing. Only the SMTP transport against a local sink and the outbox/retry logic are verified. |
| Neon PostgreSQL, Netlify hosting, scheduled functions | Not deployed anywhere. Five scheduled functions exist (`netlify/functions/jobs-*.mts`) and are unit-tested for schedule and trigger, not run on Netlify. |
| Proxy database lookup for the 404 | Works on `next start`; **unverified on Netlify's middleware runtime** (docs/NETLIFY.md has the fallback). |
| Backups and recovery | Procedure written (docs/OPERATIONS.md, docs/EXTERNAL-SETUP.md §6). **No restore has been rehearsed**: no PostgreSQL client tools (`pg_dump`/`pg_restore`) exist on the development machine and no Neon account exists. |
| Monitoring and alerting | In-app alerts (low stock, new tickets, dead emails, stopped jobs, integrity) are implemented and integration-tested. No external uptime monitor or log retention is configured. |
| Content-Security-Policy | Report-only; enforcing needs a staging review of reports. |
| Admin MFA enrolment, refund approval, bulk product import in a browser | Covered by integration tests only. |
| Customer "Valid until / Expired" text in the browser | The API value is verified; the rendered wording on the account page is not browser-checked. |
| CI itself | The workflow changes (warm-up step, 6 GB heap for the dev server, admin suite) have not run on GitHub. |

## 3. BLOCKED BY EXTERNAL INPUT (exact action needed)

| # | Needed from | Action |
|---|---|---|
| 1 | Business owner | Stripe account in the registered company name; written confirmation from Stripe that software-licence resale is accepted; test keys, then live keys; webhook endpoints (docs/EXTERNAL-SETUP.md §2). |
| 2 | Business owner | Postmark account, verified sending **domain** (DKIM, Return-Path, SPF, DMARC), Server token → `SMTP_URL`, `MAIL_FROM` (§3). |
| 3 | Business owner | Neon project (staging and production branches), the restricted role applied, pooled `DATABASE_URL` (§4). |
| 4 | Business owner | Netlify site, environment variables, domain and HTTPS (§5); generate and **back up off-site** `ENCRYPTION_KEY`; generate `JOBS_SECRET` (§0). |
| 5 | Business owner | Registered seller identity, company registration number, VAT number, registered address (B3). Nothing was invented. |
| 6 | Lawyer | Approved Terms of Sale, Privacy Policy, Withdrawal Policy, Refund Policy with versions (B4). Production checkout stays disabled until configured. |
| 7 | Tax adviser | Approved EU VAT / UAE tax rules (`TAX_RULES_JSON`) and invoice requirements (B5). |
| 8 | Business owner + lawyer | Data-retention policy; account deletion is intentionally not built until it exists (B5). |
| 9 | Business owner | Authorised suppliers and agreements; genuine licence stock; real catalogue, prices and regions (B7). No fake keys exist in production by design. |
| 10 | Business owner | Documented usage permission and a named approver for every product image; an official or licensed Microsoft logo file. |
| 11 | Business owner | Monitored support mailbox (`SUPPORT_ALERT_EMAIL`) and operations mailbox (`OPS_ALERT_EMAIL`). |
| 12 | Business owner | Explicit permission to deploy to staging, and later to production (Phases 5 and 6). |
| 13 | Machine with network access | Run the backup/restore drill once Neon and `pg_dump`/`pg_restore` exist. |

## 4. Decisions still open (small, not blocking staging)

* May a customer **reveal** a key after its supplier-confirmed expiry? Today yes (it is theirs and paid for; nothing revokes a revealed key). If not, say so.
* Should **expiring-soon unsold stock** raise an operations alert? Not built.
* Unknown-slug 404 relies on the proxy; if Netlify cannot run it, accept a branded not-found page with status 200 and `noindex`, or choose another approach.

## 5. Known limitations (honest list)

* The browser suites need the development server restarted between suites on a small machine (it restarts itself near 80% of Node's heap); CI is given a larger heap. See e2e/README.md.
* The dev-only "instant navigation" notice for `/account/orders` is a Next development message, not a runtime fault.
* Bundles, guest checkout, supplier API automation, online breached-password lookup and margin reporting are deliberately deferred (decisions B10, B11, D-07, B7).

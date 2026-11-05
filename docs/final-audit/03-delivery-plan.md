# 03 — Delivery assessment and action plan

## Production readiness

| Delivery target | Ready? | Why |
|---|---|---|
| **A. Public catalogue only** (browse, compare, wishlist; accounts hidden) | **Yes, once the deploy items are done** | Code fixes are in. Still needed: a canonical host and `TRUSTED_PROXY_HOPS` set (M4, R1), a privacy page (B2), and CI. |
| **B. Catalogue + customer accounts** | **No** | Account emails are never delivered (B1). Throttling is now in place (H1 fixed). |
| **C. Selling licences** | **No** (by design) | Every open item in [PRODUCTION-COMMERCE-CHECKLIST.md](../PRODUCTION-COMMERCE-CHECKLIST.md) applies: payment provider, tax rules, supplier and reseller agreements, real stock, checkout UI, refunds, invoices, admin MFA, monitoring. |

The backend for C is built and well tested (273 unit tests, 207 integration tests, all passing). What remains is
integrations, business inputs and the storefront checkout UI. Little of it is rework.

## Prioritised action plan

**P0 — before any production deploy (target A)**
1. ~~M5, M6, M7, H2, M3~~ done (da5acd8).
2. M4: choose one canonical host, redirect the other at the edge, and set `NEXT_PUBLIC_SITE_URL` to it at build **and** run time (R4).
3. R1: set `TRUSTED_PROXY_HOPS` to the number of proxies in front of the app, and verify it.
4. B2: privacy policy, terms and company details (content comes from LicenseHub).
5. Set up CI: `npm ci` → `typecheck` → `lint` → `catalogue:test` → `test:integration` → `build`.
6. Edge protection and hardening from [05](05-security-abuse-protection.md#3-prioritised-hardening-plan): CDN/WAF with bot management and edge rate limits (S1), `poweredByHeader: false` (S7), body-size caps (S6), and `/admin` restricted at the edge (S4).
7. API and database exposure from [06](06-api-database-exposure.md): origin reachable only through the CDN (A1), `/api/admin` restricted at the edge (A3), separate migrator and app database roles (D1), `sslmode=verify-full` (D2), private-network database (D3), timeouts and pool size (D4).
8. UI trust basics from [04](04-ui-ux-review.md): legal and company pages and footer (U1), stale "no accounts" copy (U7), small-target fix (U16).

**P1 — before enabling customer accounts (target B)**
1. B1: a real `EmailSender`, chosen from env, with a start-up check in production.
2. M2: nonce CSP, at least on `/admin`. Note: a nonce makes the affected pages dynamic, so check it against Partial Prerendering.
3. Admin MFA (checklist, S4), Turnstile + honeypot + breached-password check (S3), email abuse controls (S8), log shipping and alerts (S11).
4. ~~H1, M1~~ done. On multi-instance self-hosting, decide on a shared cache handler (R2).
5. Form UX: per-field friendly errors with `aria-invalid` (U13), terms and privacy on registration (U5), hide verification until email works (U6).
6. Accessibility fixes from the axe audit: carousel list semantics (U26), underlined inline links (U27), utility-bar landmark (U28), heading order (U29), slide roles (U30), and touch-target size (U16). Then a screen-reader pass.

**P2 — commerce launch (target C)**: follow the checklist end to end. Engineering items there: the payment provider
adapter and webhook, refunds, the checkout UI connected to `/api/cart|orders|payments`, licence delivery email,
scheduled `releaseExpiredReservations` (L1), monitoring and alerting, backups and restore drill, and DB role
hardening for `AdminAuditLog`. Also: VAT-inclusive consumer prices (U2), purchase details on product pages (U3), withdrawal-right consent (U4), basket sync for signed-in users (U9), carding and licence-fraud controls (S10), and a third-party penetration test.

**Optional:** L4 (ESLint upgrade) and L5 (roadmap tidy-up). L2 and L3 are done.

## Delivery checklist (target A/B)

- [ ] CI is green on a clean checkout with no database variables at build time
- [ ] `npm run test:integration` passes 3 times in a row (flake fixed)
- [ ] Production PostgreSQL provisioned; `npm run db:migrate` applied; backups and restore tested
- [ ] `npm run db:seed` (or a reviewed import) loaded the approved catalogue
- [ ] First `super_admin` created with `npm run admin:create`; the default admin list is reviewed
- [ ] Env set in the host's secret store: `DATABASE_URL`, `NEXT_PUBLIC_SITE_URL` (canonical); `COMMERCE_ENABLED` unset
- [ ] Canonical host redirect in place; HTTPS only (HSTS is already sent)
- [ ] `TRUSTED_PROXY_HOPS` set; rate-limit client address verified behind the real proxy (a forged leading `X-Forwarded-For` entry does not change the bucket, and two different real clients do not share one)
- [ ] Email provider live, **or** registration and reset hidden (target A)
- [ ] Privacy policy, terms and company details published
- [ ] Error logging shipped to a log service; alert on 5xx rate
- [ ] `/api/dev/outbox` returns 404 in production (it does when `NODE_ENV=production`; confirm on the deployed host)
- [ ] Smoke test: home, listing, filters, product page, compare, wishlist, sign-in, admin sign-in, one admin edit visible on the storefront
- [x] README and docs updated (H2, M3)

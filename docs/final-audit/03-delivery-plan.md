# 03 — Delivery assessment and action plan

## Production readiness

| Delivery target | Ready? | Why |
|---|---|---|
| **A. Public catalogue only** (browse, compare, wishlist; accounts hidden) | **Nearly**: about 1–2 days | Code is sound. Needs build and CI fixes (M5–M7), caching (M1), a single canonical host (M4), a privacy page (B2), and accurate docs (H2, M3). |
| **B. Catalogue + customer accounts** | **No** | Account emails are never delivered (B1), and sign-in throttling can be bypassed behind some proxies (H1). |
| **C. Selling licences** | **No** (by design) | Every open item in [PRODUCTION-COMMERCE-CHECKLIST.md](../PRODUCTION-COMMERCE-CHECKLIST.md) applies: payment provider, tax rules, supplier and reseller agreements, real stock, checkout UI, refunds, invoices, admin MFA, monitoring. |

The backend for C is built and well tested (272 unit tests, 205 of 206 integration tests). What remains is
integrations, business inputs and the storefront checkout UI. Little of it is rework.

## Prioritised action plan

**P0 — before any production deploy (target A)**
1. M5: make `getDb()` lazy in `src/lib/catalogue/source.ts`, so builds need no database variable.
2. M6: `"typecheck": "next typegen && tsc --noEmit"`.
3. M7: deterministic `orderBy` in the `statuses()` test helper.
4. M4: choose one canonical host, redirect the other at the edge, and set `NEXT_PUBLIC_SITE_URL` to it.
5. B2: privacy policy, terms and company details (content comes from LicenseHub).
6. H2 + M3: correct the rate-limit docs and replace the README template.
7. Set up CI: `npm ci` → `typecheck` → `lint` → `catalogue:test` → `test:integration` → `build`.

**P1 — before enabling customer accounts (target B)**
1. B1: a real `EmailSender`, chosen from env, with a start-up check in production.
2. H1: a trusted client address for the host, a per-email limiter, and a separate `adminLogin` limiter.
3. M2: nonce CSP, at least on `/admin`.
4. Admin MFA (checklist).
5. M1: `"use cache"` + tags on catalogue reads, invalidated by admin writes.

**P2 — commerce launch (target C)**: follow the checklist end to end. Engineering items there: the payment provider
adapter and webhook, refunds, the checkout UI connected to `/api/cart|orders|payments`, licence delivery email,
scheduled `releaseExpiredReservations` (L1), monitoring and alerting, backups and restore drill, and DB role
hardening for `AdminAuditLog`.

**Optional:** L2–L5 (password-change limiter, sitemap/robots, ESLint upgrade, roadmap tidy-up).

## Delivery checklist (target A/B)

- [ ] CI is green on a clean checkout with no database variables at build time
- [ ] `npm run test:integration` passes 3 times in a row (flake fixed)
- [ ] Production PostgreSQL provisioned; `npm run db:migrate` applied; backups and restore tested
- [ ] `npm run db:seed` (or a reviewed import) loaded the approved catalogue
- [ ] First `super_admin` created with `npm run admin:create`; the default admin list is reviewed
- [ ] Env set in the host's secret store: `DATABASE_URL`, `NEXT_PUBLIC_SITE_URL` (canonical); `COMMERCE_ENABLED` unset
- [ ] Canonical host redirect in place; HTTPS only (HSTS is already sent)
- [ ] Rate-limit client address verified behind the real proxy (send a forged `X-Forwarded-For` and confirm the limit still applies)
- [ ] Email provider live, **or** registration and reset hidden (target A)
- [ ] Privacy policy, terms and company details published
- [ ] Error logging shipped to a log service; alert on 5xx rate
- [ ] `/api/dev/outbox` returns 404 in production (it does when `NODE_ENV=production`; confirm on the deployed host)
- [ ] Smoke test: home, listing, filters, product page, compare, wishlist, sign-in, admin sign-in, one admin edit visible on the storefront
- [ ] README and docs updated (H2, M3)

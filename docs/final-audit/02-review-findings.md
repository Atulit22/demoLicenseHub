# 02 — Review findings

Scope: every module was read at the level its risk justified. Most effort went to authentication, the HTTP gate,
admin authorization, payments, licence encryption and reveal, and order and reservation concurrency, because those
paths handle money, keys and accounts. **Confirmed** means verified in code or by a command. **Risk** means it depends
on deployment or future use. Check results are in [README.md](README.md#verification-run).

Severity: **Blocker** (must fix before delivery) · **High** · **Medium** · **Low** (worth doing, not urgent).

`file:line` references in findings already marked **Fixed** point at the pre-fix code (commit 2bc87c9). Open findings point at the current code.

## Resolution status (updated 2026-10-31, commit da5acd8 and the follow-up review commit)

| Finding | Status |
|---|---|
| M5 build needs `DATABASE_URL` | **Fixed**: catalogue reads `await io()` (`src/lib/catalogue/index.ts`); build verified with no `DATABASE_URL` |
| M6 typecheck on clean checkout | **Fixed**: `next typegen && tsc --noEmit` |
| M7 flaky integration test | **Fixed**: deterministic `orderBy` |
| H1 spoofable rate-limit address | **Fixed**: trusted hop (`TRUSTED_PROXY_HOPS`), per-email `account` limiter, separate `adminLogin`. Verified live: 10 attempts with a rotated `X-Forwarded-For` → 429 |
| L2 password change / verify-email unlimited | **Fixed** |
| M1 no catalogue caching | **Fixed**: `"use cache"` + `cacheTag("catalogue")`, expired after every successful admin write. Verified live (direct DB edit stays cached; admin edit visible on the next request) |
| M4 silent Origin refusals | **Mitigated**: logged as `request.origin_refused`; the canonical-host redirect is still a deploy task |
| L3 robots / sitemap | **Fixed**: `src/app/robots.ts`, `src/app/sitemap.ts`, `metadataBase` |
| H2, M3 docs drift / README | **Fixed** |
| B1 email, B2 legal content, M2 CSP, L1, L4, L5 | **Open**. These need a provider choice, business content, or separate work (see [03-delivery-plan.md](03-delivery-plan.md)) |

New findings from the post-fix review are at the end of this file.

## Overall verdict on code quality

The codebase is well built. It has clear layering, fails closed, and keeps comments close to the code. These are
already handled well, so they are **not** findings: server-side hashed sessions, `__Host-` cookies, constant-time
login, Origin check plus JSON-only bodies against CSRF, RBAC checked on every page and API call (architecture tests
enforce it), an audit log written in the same transaction as the change, idempotent orders and payments, a webhook
replay ledger, `FOR UPDATE SKIP LOCKED` key reservation, encrypted licence keys whose reveal is logged before decryption,
log redaction, and generic error responses. The findings below are about what is **missing for launch** and about
**drift**, not about broken design.

---

## Blockers for a public launch (accounts enabled)

### B1. Account emails are never delivered in production — Confirmed
- **Evidence:** `src/server/auth/email.ts:59` — `defaultEmailSender` returns `unconfiguredSender` outside `next dev`, and that sender only logs a warning.
- **Impact:** in production, customers who register can never verify their email address, and nobody can reset a forgotten password. This is a support dead end from day one.
- **Fix:** implement `EmailSender` for a provider (for example Postmark, SES or Resend), choose it from env, and fail the start-up health check when it is not set in production. Alternatively, hide registration and reset until the provider is ready.

### B2. Legal and company information is not in place — Confirmed (business input)
- **Evidence:** [PRODUCTION-COMMERCE-CHECKLIST.md](../PRODUCTION-COMMERCE-CHECKLIST.md) lists terms, privacy policy, company details (`src/lib/site.ts`) and the reseller authorisation as open.
- **Impact:** the site collects personal data (accounts, addresses), so a privacy policy is required before launch even while commerce is off.
- **Fix:** LicenseHub supplies the content, and it is published as storefront pages linked from `SiteFooter`.

## High

### H1. Rate-limit identity can be spoofed, and there is no per-account lockout — Risk (depends on host)
- **Evidence:** `src/server/rateLimit.ts:51-54` trusts the **first** `X-Forwarded-For` hop. Proxies that append to the header (nginx `proxy_add_x_forwarded_for`, many load balancers) pass the client's own value through. Every limiter (`authHandlers.ts:70,94,167,185,272`) keys only on address.
- **Impact:** an attacker can rotate a fake `X-Forwarded-For` value and get a fresh bucket each time, which removes the brute-force limit on customer and **admin** sign-in. Admins have no MFA (checklist).
- **Fix:** take the client address from a trusted source for the chosen host (the platform header, or the right-most hop minus a configured proxy count). Also add a per-email limiter on `login`, `adminLogin` and `forgot-password`. Use a separate `adminLogin` limiter, because the customer and admin forms share the `login` bucket today.

### H2. Documentation contradicts the code on rate limiting — Confirmed
- **Evidence:** `src/server/commerce/http.ts:18-19`, `docs/AUTHENTICATION.md:110` ("NOT implemented") and `docs/PRODUCTION-COMMERCE-CHECKLIST.md` (two open items) all say it is not built. It is built: `src/server/rateLimit.ts`, the `RateLimitBucket` table, and `rateLimit` on 7 routes.
- **Impact:** operators and reviewers will plan around a gap that does not exist, or miss the limits that are actually there (the `reveal` and `payment` limits, and the `RATE_LIMITS` env).
- **Fix:** update the three places and list the limiters, their defaults and what is still not covered.

## Medium

### M1. The storefront hits PostgreSQL on every request with no caching — Confirmed
- **Evidence:** `src/lib/catalogue/source.ts` (no fallback, no cache), `src/app/(store)/page.tsx:19` ("read from PostgreSQL per request"). `HomeCatalogueShelf` alone runs 8 tab queries. There are no `"use cache"` or `cacheTag` calls in `src`, even though `cacheComponents: true` is set.
- **Impact:** latency and database load grow with traffic, and any database blip takes down every public page.
- **Fix:** wrap the read functions in `src/lib/catalogue/index.ts` with `"use cache"` + `cacheLife` + `cacheTag("catalogue")`, and call `updateTag("catalogue")` from the admin catalogue, pricing and availability mutations. Read `node_modules/next/dist/docs/` for the version-16 API before writing it (AGENTS.md).

### M2. No Content-Security-Policy — Confirmed (known)
- **Evidence:** `next.config.ts:8-9`. Other security headers are set.
- **Impact:** if an XSS bug appears, nothing limits it. Sessions are HttpOnly, but an admin page could still be driven by injected script.
- **Fix:** nonce-based CSP generated in `src/proxy.ts`. At minimum apply it to `/admin`, which needs the matcher widened.

### M3. README is the create-next-app template — Confirmed
- **Evidence:** `README.md:1-36` (mentions `app/page.tsx` and Geist). Useful content only starts at "Commerce foundation".
- **Impact:** a new developer cannot find setup steps.
- **Fix:** replace the template with setup steps (`db:dev` → `db:migrate` → `db:seed` → `admin:create` → `dev`) and link to `docs/`.

### M4. `NEXT_PUBLIC_SITE_URL` must match the served origin exactly — Risk (config)
- **Evidence:** `src/server/commerce/http.ts:59-67, 131`. Every mutating request is refused with 403 when the setting is unset or differs from the request origin, and that includes sign-in.
- **Impact:** a `www` vs apex domain or a preview-deployment URL breaks sign-in and every admin write, and the only symptom is `origin_not_allowed`.
- **Fix:** redirect to one canonical host at the edge, document it in the deploy runbook, and optionally log the refused origin at `warn`.

### M5. `npm run build` fails unless `DATABASE_URL` is set, even though no database is contacted — Confirmed
- **Evidence:** a clean build stops while prerendering `/account/addresses` with `DATABASE_URL is not set`. The same build **passes** with an unreachable URL (`postgresql://u:p@127.0.0.1:1/none`, 99/99 pages). The cause is `src/lib/catalogue/source.ts:20`, which calls `getDb()` eagerly when the repository is built, and `getDb()` throws when the variable is unset (`src/server/db/prisma.ts:24`). This contradicts the comment at `prisma.ts:4` ("building the app never needs a database").
- **Impact:** CI and Docker builds fail unless a database variable is injected at build time, and that encourages putting real credentials into the build stage.
- **Fix:** pass a lazy getter to the repository, for example `createStorefrontRepository(() => getDb())`, or resolve the database inside each query.

### M6. `npm run typecheck` fails on a clean checkout — Confirmed
- **Evidence:** `tsc --noEmit` → `src/app/layout.tsx(35,50): Cannot find name 'LayoutProps'`. The global route types only exist after `next typegen` or `next build`. After `npx next typegen`, typecheck passes with 0 errors.
- **Fix:** change the script to `"typecheck": "next typegen && tsc --noEmit"`.

### M7. Flaky integration test — Confirmed
- **Evidence:** `src/server/repositories/licences.integration.ts:207`. The test "fulfil: a paid order gets one key per unit…" failed in the full run and in 1 of 3 isolated reruns. The `statuses()` helper (line 31) orders by `createdAt` only, while reservation picks by `createdAt, id` (`reservations.ts:27`). Keys stocked in the same millisecond therefore come back in a different order. This is a test bug, not an application bug.
- **Fix:** `orderBy: [{ createdAt: "asc" }, { id: "asc" }]` in `statuses()`.

## Low

| # | Finding | Evidence | Fix |
|---|---|---|---|
| L1 | Expired licence reservations are never released by a scheduled job. They are reclaimed lazily by the next reservation, so there is no correctness bug, but inventory views show stale `reserved` keys. | `releaseExpiredReservations` in `src/server/repositories/licences.ts:52` has no caller | Run it from a cron route or job once commerce is enabled |
| L2 | `POST /api/customer/password` and `verify-email` have no rate limit | `authHandlers.ts` (no `rateLimit` on these routes) | Add the `password` limiter keyed by session |
| L3 | No `robots.ts`, `sitemap.ts` or `metadataBase` for a public catalogue | `src/app` | Add both; generate the sitemap from the catalogue |
| L4 | ESLint 9 is deprecated, and 16 moderate advisories sit in the dev-only lint chain (`minimatch`) | `npm audit` (production dependencies: 0) | Upgrade ESLint and `eslint-config-next` when convenient |
| L5 | `roadmap.md` (2,282 lines) mixes plan and status | repo root | Move it to `docs/`, mark what is done, and link it from README |

## Missing functionality (expected, tracked, not defects)

The storefront basket is localStorage-only, and `/checkout` is a summary with a disabled button
(`src/components/basket/CheckoutSummary.tsx:59`). The UI is not connected to the server cart, order or payment APIs.
There is no real payment provider (only `fake`, which is refused in production), no refund workflow, no invoices, no
tax rules, no admin MFA and no GDPR export or deletion. All of these are already listed in
[PRODUCTION-COMMERCE-CHECKLIST.md](../PRODUCTION-COMMERCE-CHECKLIST.md). They block **commerce** launch, not
**catalogue** launch.

---

## Post-fix review (fresh pass over the fix commit)

I re-read every changed file, checked each decision against the Next 16 docs in `node_modules/next/dist/docs`, and
exercised the change against a running production build (`next start` + seeded PostgreSQL).

**Fixed during this review**
- `route()` awaited the cache invalidation after an admin write, so if invalidation had thrown, a committed write would have been answered with 500. It is now caught and logged (`catalogue.invalidate_failed`), and the cache lapses on its own (`src/server/commerce/http.ts`).

**Residual risks introduced or exposed by the fixes**

| # | Severity | Finding | Action |
|---|---|---|---|
| R1 | Medium (deploy) | `TRUSTED_PROXY_HOPS` defaults to 1. If there are two proxies in front of the app (CDN + load balancer) and it stays at 1, every visitor is bucketed under the inner proxy's address, so the shared `login` budget (20 per 15 min) can block **all** sign-ins. With no proxy at all, the single header entry is client-controlled (the per-email limit still applies). | Set it per host. Verify it on the deployed host with a forged header (checklist item). |
| R2 | Low (deploy) | The default `"use cache"` store is per process. When the app is self-hosted on several instances, an admin edit clears only the instance that served it; the others catch up within the `minutes` profile (revalidate 1 min). | Accept the lag, or configure a shared `cacheHandlers` store (worth reading: Next "self-hosting" guide). |
| R3 | Low | Changes that do not go through the admin API (seed and import scripts, and orders changing stock once commerce is on) appear on the storefront after up to about 1 minute. Ordering re-checks orderability and price on the server, so the lag can never cause a wrong charge. | When enabling commerce, consider calling `invalidateCatalogue()` after fulfilment. |
| R4 | Low | `metadataBase` in `src/app/layout.tsx` takes `NEXT_PUBLIC_SITE_URL` at **build** time (Next inlines `NEXT_PUBLIC_*`). `robots.txt` and `sitemap.xml` read it at runtime. | Set `NEXT_PUBLIC_SITE_URL` in the build environment too. |
| R5 | Low (accepted) | The per-email `account` limiter lets someone who knows an address block its sign-in for one 15-minute window. | Documented trade-off (`docs/COMMERCE-SLICE.md`). Revisit with admin MFA. |

No other correctness, security or performance problems were found in the diff. The test seams are unchanged:
injected repositories and plain `node --test` bypass the Next cache.

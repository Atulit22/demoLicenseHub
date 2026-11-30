# 07 — Closeout: every audit finding against the current code

The audit in this folder was written on 2026-10-31. The code has moved on a great deal since (checkout, Stripe, SMTP mail, admin two-step
sign-in, scheduled jobs, report-only CSP). This file re-checks **each finding against the code as it is now**, and records what this
closeout changed. Nothing here was committed, pushed or deployed. Where a finding needs an account, a decision or a document that only
the business can supply, it says so and nothing was invented.

Status words:

* **Done now**: changed in this closeout; the proof column names the test.
* **Already done**: the code was already correct when re-read (and, where stated, proven by an existing test).
* **External**: cannot be completed or proven without an account, credential, document, decision or a deployment (the deployment itself needs the owner's written permission).
* **Open**: could be done in code but was deliberately not (reason given).

## Blockers

| # | Finding | Status | Notes / proof |
|---|---|---|---|
| B1 | Account email never delivered in production | **External** | SMTP transport, outbox, retry and dead-letter handling exist and are tested against a local sink. A real send with SPF/DKIM/DMARC passing needs a provider account and a verified sending domain (`docs/EXTERNAL-SETUP.md` B2). |
| B2 | Legal and company information | **Done now** (structure) / **External** (text) | `/privacy` and `/refunds` added next to the existing `/terms`, linked from the footer and the sitemap. Each says plainly that it is unpublished until approved wording is supplied in `src/lib/legal.ts` (`LEGAL_PAGES`); no legal text was invented. `/privacy` states only verified technical facts (what is stored on the device). Company details come from Admin > Settings and print in the footer. The wording itself needs the lawyer. |

## High / Medium / Low (`02-review-findings.md`)

| # | Status | Notes |
|---|---|---|
| H1 spoofable rate-limit address | Already done | `TRUSTED_PROXY_HOPS`, per-email limiter, separate admin limiter; probes in `scripts/security-probes.mjs`. Must still be verified behind the real proxy. |
| H2 docs contradict code | Already done | Limiter table in `docs/COMMERCE-SLICE.md` (now includes `cartCreate`). |
| M1 catalogue caching | Already done | `"use cache"` + `catalogue` tag in `src/lib/catalogue/index.ts`. |
| M2 Content-Security-Policy | **External** (staging) | Sent in report-only mode with a report endpoint; enforcing needs a staging review of reports (`docs/SECURITY-AUDIT.md`). A nonce policy would make pages dynamic; the baseline is the deliberate trade-off. |
| M3 README | Already done | |
| M4 canonical host | **External** | Deployment task (edge redirect); refusals are logged as `request.origin_refused`. |
| M5 build needs `DATABASE_URL` | Already done | Verified again by the production build (see the report). |
| M6 typecheck on clean checkout | Already done | `typecheck` is `next typegen && tsc --noEmit`. |
| M7 flaky integration test | Already done | |
| L1 expired reservations never released | Already done | Job `releaseExpiredReservations` is registered (`src/server/jobs/index.ts`); Netlify schedule exists. |
| L2 password change / verify-email unlimited | Already done | |
| L3 robots / sitemap / metadataBase | Already done | Sitemap now also lists `/terms`, `/privacy`, `/refunds`. |
| L4 ESLint chain advisories | Open | `npm audit --omit=dev`: 0 vulnerabilities. 7 moderate remain in the dev-only lint chain; fixing needs a major `eslint-config-next` upgrade, which was not done blind. |
| L5 `roadmap.md` at repo root | Open | Organisational only; moving it would break links in other session documents. |
| R1–R5 deploy residuals | **External** | `TRUSTED_PROXY_HOPS`, shared cache handler, build-time `NEXT_PUBLIC_SITE_URL`: all deployment settings. |

## UI/UX (`04-ui-ux-review.md`)

| # | Status | Notes |
|---|---|---|
| U1 legal and company info | **Done now** (pages, footer links) / **External** (text) | See B2. |
| U2 prices shown without VAT | **External** (decision) | B2C vs B2B is a business decision (`BUSINESS_DECISIONS_REQUIRED.md`); the footer and listing still say "excl. VAT". |
| U3 purchase details on product pages | Already done | Delivery, activation, region, devices, users, term are shown by `ProductDetails`. |
| U4 withdrawal-right consent | Already done | Recorded on the order; checkout suite covers it. |
| U5 registration lacks terms / privacy | **Done now** | Consent line with links on `/register`. |
| U6 verification prompt is a dead end | **External** | Disappears as a problem once B1 is live; hiding it needs a delivery-configured flag that does not exist yet. |
| U7 stale "no accounts" copy | **Done now** | Wishlist copy now states that saved products are kept on this device only. |
| U8 mixed spelling / `lang` | **Done now** | `lang="en-GB"`, tagline "licences". |
| U9 basket sync | Already done | The basket uses the server cart when commerce is on and a customer is signed in (`BasketProvider`); wishlist and compare remain device-local and the page says so. |
| U10 result-count wording | **Done now** | "Showing 6 products for “office”" (no "of 49"). |
| U11 duplicated "not available" text | Open | Low polish; not changed. |
| U12 account sub-page titles | **Done now** | Title template. |
| U13 raw API error strings | Open | Field components already support `aria-invalid` / `aria-describedby`; the forms still show a combined error list. |
| U14, U15, U17, U19, U24, U25 | Open | Low polish items; none block delivery. |
| U16 touch targets under 24 px | **Done now** (code) | `py-1.5` / `py-1` on utility-bar and footer links. Not re-measured in a browser. |
| U18 ten preloaded font files | **Done now** | Serif and Mono no longer preload. |
| U20 contrast | Verified pass (audit) | |
| U21 canonical URLs | **Done now** (product, legal pages) | Listing pages (`?sort=`, `?page=`) have no canonical yet. |
| U22 OpenGraph | **Done now** (product pages) | |
| U23 JSON-LD | **Done now** | `lib/seo.ts`; `Offer` only for a LicenseHub-priced, in-stock product; `<` escaped. `lib/seo.test.ts`. |
| U26, U30 carousel semantics | Already done | The slide role is on an inner element (`CatalogueShelf.tsx`). |
| U27 inline links colour only | **Done now** | Underlined on register, sign-in and forgot-password. |
| U28 utility bar outside a landmark | **Done now** | `<nav aria-label="Utility">`. |
| U29 heading order | **Done now** | Hidden `h2` above the product grids (products, publisher pages). |

## Security and abuse (`05-security-abuse-protection.md`)

| # | Status | Notes / proof |
|---|---|---|
| S1 edge protection, WAF, DDoS | **External** | CDN/WAF account and hosting decision (`EXTERNAL-SETUP.md` B7). |
| S2 AI crawlers | **Done now** (mechanism) | `ROBOTS_BLOCK_AI_CRAWLERS=true` adds Disallow rules; off by default because it is a business policy. `lib/robotsRules.test.ts`. |
| S3 account abuse | **Done now** (honeypot) / **External** (challenge) | Hidden `website` field, refused as an invalid body: `abuseControls.integration.ts`. Turnstile/hCaptcha needs a provider account. Breached-password check is owner decision B11 (`SECURITY-AUDIT.md`). |
| S4 admin MFA and exposure | Already done (MFA) / **External** (edge) | Admin two-step sign-in exists and is covered by the production-mode probes. Restricting `/admin` at the edge is deployment. |
| S5 CSP | **External** | See M2. |
| S6 body buffered before size check | **Done now** | `readJson` streams with a cap: `commerce/gate.test.ts` (declared 10 MB pulls nothing; undeclared 50 MB stops near the cap). |
| S7 `X-Powered-By` | Already done | `poweredByHeader: false`; confirmed by the security probes. |
| S8 email abuse | Already done | Resend limited per account and per address; links built from the configured site URL (no use of the request `Host`). |
| S9 limiter store in main DB | Accepted | As the audit says. |
| S10 licence fraud and carding | **Done now** (anonymous cart limit) / **External** (provider tools) | `cartCreate` limiter: `abuseControls.integration.ts`. First-order and daily spend caps and reveal limits already exist. Stripe Radar / 3-D Secure need the Stripe account. |
| S11 logging and detection | Already done (in-app alerts) / **External** (shipping, alerting) | |
| S12 future-proofing | Already done | CSV export neutralises formula-leading cells (`repositories/reports.ts`); JSON-LD is escaped (U23). |

## API and database exposure (`06-api-database-exposure.md`)

| # | Status | Notes |
|---|---|---|
| A1 origin reachable directly | **External** | Network configuration and an origin secret at the edge. |
| A2 reads not same-site checked | **Done now** | `Sec-Fetch-Site: cross-site` refused in `route()`; a test fails if any source sets a CORS header or `SameSite=None`: `gate.test.ts`, `abuseControls.integration.ts`. |
| A3 admin API public | **External** (edge) | MFA exists. |
| A4 public endpoints without limits | **Done now** (cart) | Catalogue lookup remains unlimited in-app by design; limit it at the edge. |
| A5 webhook IP allow-list | **External** | Provider's published ranges, at the edge. |
| A6 response contents | **Done now** | `catalogue/exposure.test.ts` pins the public view keys. It also found and fixed a real over-exposure: `availability.quantity` (exact stock count) and `availability.text` (supplier wording) were sent to the browser although no page uses them; they are now stripped. |
| A7 verified safe | Info | Re-run `tools/probe-endpoints.mjs` after route changes; `scripts/security-sweep.mjs` covers 166 route/method pairs. |
| D1 single all-powerful DB credential | **External** (apply) | `prisma/roles.sql` exists; it must be applied on the host with the migrator and app roles. |
| D2 TLS not required | **External** | `deploy:check-env` FAILs a production URL without `sslmode`; the host's connection string must carry it. |
| D3 database network exposure | **External** | |
| D4 pool and timeouts | Already done (pool) / **External** (role timeouts) | `poolSettings` caps connections on serverless; `statement_timeout` is a role setting applied with D1. |
| D5–D7 secrets, plain PII, monitoring | **External** | Secret manager, provider encryption, monitoring. |

## What this closeout changed (files)

Server: `src/server/commerce/http.ts` (capped body read, cross-site refusal), `src/server/services/handlers.ts` (`cartCreate` limit),
`src/server/services/authHandlers.ts` (honeypot), `src/server/rateLimit.ts` (`cartCreate`), `src/lib/catalogue/views.ts` (public availability).
Storefront: `src/app/layout.tsx`, `src/lib/site.ts`, `src/lib/legal.ts`, `src/lib/seo.ts`, `src/lib/robotsRules.ts`, `src/app/robots.ts`,
`src/app/sitemap.ts`, `src/app/(store)/{privacy,refunds}/page.tsx` (new), `products/page.tsx`, `products/[slug]/page.tsx`,
`publishers/[slug]/page.tsx`, `wishlist/page.tsx`, `account/layout.tsx`, `src/components/layout/{SiteFooter,UtilityBar}.tsx`,
`src/components/auth/{RegisterForm,LoginForm,ForgotPasswordForm}.tsx`.
Tests (new): `src/lib/seo.test.ts`, `src/lib/robotsRules.test.ts`, `src/lib/catalogue/exposure.test.ts`, `src/server/commerce/gate.test.ts`,
`src/server/services/abuseControls.integration.ts`. Docs: `.env.example` (`ROBOTS_BLOCK_AI_CRAWLERS`), `docs/AUTHENTICATION.md`, `docs/COMMERCE-SLICE.md`,
`docs/SECURITY-AUDIT.md`, `docs/EXTERNAL-SETUP.md`, this file.

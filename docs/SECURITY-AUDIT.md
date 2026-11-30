# Security audit: production-security phase (2026-11-10)

Scope: the items listed for the pre-staging phase. Each line says what exists, how it was verified, and what only a real deployment can prove.
Nothing here was run against a hosted system, a real Stripe account or a production database.

| Item | Status | Evidence |
|---|---|---|
| Restricted database account | **Ready to apply** | `prisma/roles.sql`; `src/server/db/roles.integration.ts` runs the whole purchase path as a member of `licensehub_app` and gets `42501` for 12 forbidden statements. `docs/NETLIFY.md` §10 B4–B6 applies it and uses the restricted login as Netlify's `DATABASE_URL`. Not yet applied to any hosted database. |
| Audit-trail protection | **Done in code, two layers** | Triggers forbid `UPDATE/DELETE` on `AdminAuditLog`, `FulfilmentEvent`, `Invoice`; the runtime role additionally has no `UPDATE/DELETE` there, no `TRUNCATE`, no ownership (no `ALTER`, `DROP`, `DISABLE TRIGGER`). |
| Content-Security-Policy | **Report-only, shipped** | `src/server/security/csp.ts`, header in `next.config.ts`, reports to `POST /api/csp-report` (16 KB cap, sanitised, logged, no database, 120 reports/min/instance). See below. |
| Trusted proxy | **Configurable; verify on deploy** | `TRUSTED_PROXY_HOPS=1` for Netlify (`docs/NETLIFY.md` §6). New: Admin > Configuration, "Client address seen by rate limiting", compares the limiter's chosen address with Netlify's `x-nf-client-connection-ip` and says whether the hop count is right (`diagnoseClientAddress`, `src/server/rateLimitDiagnosis.test.ts`). |
| Webhook body limit | **Done** | `src/server/security/body.ts`: a declared `Content-Length` over 256 KB is refused before reading; otherwise reading stops the moment the stream passes 256 KB (bytes, not characters). Previously the whole body was buffered first. Tested with and without a declared length (`stripe.integration.ts`). Netlify/AWS also cap function payloads (6 MB). |
| Admin MFA on a production build | **Verified locally on `next build` + `next start`** | 21/21 checks: see below. Not yet on Netlify. |
| Customer data export | **Done (export only)** | `GET /api/customer/export`, "Download my data" on the account page. See below. Deletion is not built: retention is a legal decision (B5). |
| Breached-password protection | **Requirements written; blocked on B11** | See below. |
| Disputed licences, fraud policy | **Not decided, not changed** | D-09 and B9 remain owner decisions; nothing was implemented for them. |

## Content-Security-Policy (report-only)

Policy (production): `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:;
font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; manifest-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none';
form-action 'self'; report-uri /api/csp-report; report-to csp`. The development server adds `'unsafe-eval'` and `ws:` for hot reload only.

Measured on the production build (`next start`, throw-away database), headless Edge: **0 violation reports** from `/`, `/products`, a product
page, `/login`, `/register`, `/admin/login`, `/help`, `/terms`, `/categories`. A positive control (a page with `eval` and a foreign script, same
reporting endpoint) produced exactly 2 reports, so the pipeline works and the zero is real. Report sanitising verified: a report for
`/x?token=abc` is logged as page `/x`.

Not covered yet: pages behind sign-in (account, checkout, admin console) on the production build, Stripe's redirect, other browsers.
**Before enforcing:** run staging for a period, read `csp.violation` log lines, then change the header name to `Content-Security-Policy`. The
known weakness that remains even when enforced is `'unsafe-inline'` for scripts; removing it needs a nonce or hash policy, which conflicts with
the prerendered shell (Cache Components) and is a separate decision.

## Admin two-step sign-in on a production build

`next build` + `next start` (`NODE_ENV=production`, site URL `https://lh-staging.example.test`, throw-away database, script
`mfa-prod.mjs` in the session scratchpad):

* password sign-in of an un-enrolled administrator: console API answers `403 mfa_required`;
* enrolment: wrong code refused (400); right TOTP code enables two-step and returns 10 recovery codes;
* sign-in afterwards: password alone yields only a challenge, no cookie, console `401`; wrong code `401`; right code creates the session;
* a recovery code signs in once; the same code a second time is refused (`401`);
* cookie: `__Host-lh_admin`, `Secure`, `HttpOnly`, `SameSite=Strict`, `Path=/`;
* headers: CSP report-only with no `unsafe-eval`; HSTS, `nosniff`, `X-Frame-Options: DENY`; `/api/health` 200 against the database.

One check was weak and is not counted as proof: the `/admin/dashboard` *page* for an un-enrolled administrator was only checked by a text
heuristic. The API gate above is the authoritative control. Still to do on Netlify: the same sign-in over real HTTPS (`docs/NETLIFY.md` §8).

## Customer data export

`GET /api/customer/export` (customer session only; `dataExport` limit 5 per hour; `Cache-Control: no-store`; JSON attachment). Holds: profile,
addresses, orders with lines, payments (provider name, amount, status), refunds (amount, status, dates), invoices, coupon use, the customer's
licences (product, status, dates), support tickets with the messages the customer can see, sign-in sessions, licence reveal history.
Excludes by explicit `select`: licence keys, password/session/token hashes, consent IP hash, provider ids, idempotency keys, internal staff notes,
the actors behind status changes and refunds. Tests: `customerExport.integration.ts` (own data only; none of 12 forbidden strings present;
401 anonymous, 403 administrator, 429 on the sixth request); a real browser on the development server showed the link and downloaded the file.

## Breached-password protection: requirements (not implemented; needs B11)

1. Check at registration, password reset and password change; never at sign-in (no lockout of existing users by a list update).
2. Option A (third party, k-anonymity): send only the first 5 hex characters of the SHA-1 of the password; compare suffixes locally; 2 s
   timeout; **fail open** with a log line, so registration never depends on the service. Privacy notice must mention it.
3. Option B (offline): a bundled list of the most common passwords (for example the top 100,000), compared case-insensitively; no network.
   Weaker, but no data leaves the server.
4. Message to the user: "This password appears in known data breaches; choose another." No indication of how often.
5. Tests: refused password, accepted password, service timeout (A), and that the plaintext never leaves the process (A sends 5 characters).

The owner chooses A, B or neither (B11). Recommendation in `docs/NEXT_DEVELOPMENT_PHASES.md`: B.

## Final-audit follow-up (request gate, public payloads, abuse controls)

Done in code after `docs/final-audit/` (see `docs/final-audit/07-closeout.md` for every finding and its status):

| Finding | What changed | Proof |
|---|---|---|
| S6 body buffered before the size check | `readJson` streams with a hard cap (`security/body.ts`) | `commerce/gate.test.ts`: a declared 10 MB body pulls nothing; a 50 MB undeclared stream stops near the cap |
| A2 reads not checked for same-site | `Sec-Fetch-Site: cross-site` is refused in `route()`; a test forbids CORS headers and `SameSite=None` in source | `gate.test.ts`, `abuseControls.integration.ts` |
| A6 nothing pinned the public payload | allow-list test on the card and detail views; `availability.quantity` and `.text` (stock count, supplier wording) are no longer sent to the browser | `catalogue/exposure.test.ts` |
| S10 / A4 anonymous cart creation unlimited | `cartCreate` limiter, 100 per 10 min per address, counted only when a new anonymous cart is created | `abuseControls.integration.ts` |
| S3 no bot filter on registration | hidden honeypot field, refused as an invalid body | `abuseControls.integration.ts` |
| S2 AI-crawler policy | `ROBOTS_BLOCK_AI_CRAWLERS=true` adds Disallow rules for known AI crawlers (off by default: a business decision) | `lib/robotsRules.test.ts` |
| U23 structured data | `Product` JSON-LD, an `Offer` only for a LicenseHub-priced in-stock product, `<` escaped | `lib/seo.test.ts` |

## Residual risks after this phase

| Risk | Severity | What closes it |
|---|---|---|
| App still connects as table owner until `prisma/roles.sql` is applied on the host | Medium | `docs/NETLIFY.md` §10 B4–B6 |
| CSP not enforcing; `'unsafe-inline'` scripts | Medium | Staging observation, then enforce; nonce/hash later |
| `TRUSTED_PROXY_HOPS` unverified on Netlify | Medium | Admin > Configuration panel on the first deploy |
| No breached-password check | Low | B11 |
| A disputed key stays visible | Low | D-09 |
| No account deletion | Medium (legal) | B5, then T7 deletion |

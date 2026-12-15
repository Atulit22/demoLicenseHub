# Security audit (2026-12-15)

Branch `release/tresbizz-launch`. Method: read the code, run the repo's own dynamic checks on throw-away databases, compare against the four reference repositories.
Status words: COMPLETED AND VERIFIED, IMPLEMENTED NOT VERIFIED, REQUIRES CREDENTIALS, BLOCKED, NOT IMPLEMENTED.
Earlier audit history: `docs/SECURITY-AUDIT.md`, `LICENSEHUB_SECURITY_AUDIT.md`. This file is the current summary; it does not replace them.

## Reference repositories (inspected, not copied)

| Repository | Licence | What the source offers | Outcome |
|---|---|---|---|
| OWASP CheatSheetSeries | CC BY-SA 4.0 (text, not code) | Checklists (Authentication, Session, CSRF, CSP, File Upload, Forgot Password, Password Storage, MFA, Unvalidated Redirects) | Used as a checklist only; nothing copied |
| Rhed-Dev/ecommerce-storefront-admin | MIT | Stripe webhook: signature check, `ProcessedStripeEvent` unique insert in the same transaction, conditional stock decrement | Our ledger is equivalent and stronger (unique (provider, event id), state machine, amount/currency proof, provider cases). Nothing to adopt |
| herihermansyah/enterprise-auth-prisma-boilerplate | README says MIT, **no LICENSE file** | Upstash Redis sliding-window limits (login 5 per 2 h) | Needs an external Redis service. Ours is database backed (`rateLimit.ts`). Not adopted; unclear licence |
| YB122/Ecommerce | **No licence** (all rights reserved) | NestJS back end, Stripe/PayPal references | Not copied; nothing applicable |

No code from any of them is in this repository, and no dependency was added.

## Verified existing controls

| Area | Finding | Status |
|---|---|---|
| Password hashing | scrypt with per-password salt (`auth/password.ts`) | COMPLETED AND VERIFIED (unit tests) |
| Sessions | Hashed token in DB, revocable; customers 30 d absolute / 7 d idle, admins 8 h / 30 min idle (`auth/session.ts`) | COMPLETED AND VERIFIED |
| Cookies | HttpOnly, Secure when production or https; admin flags probed on a production build | COMPLETED AND VERIFIED (probes 31/31) |
| Admin MFA | TOTP mandatory in production, `ADMIN_MFA_REQUIRED=false` ignored there; API answers 403 `mfa_required` | COMPLETED AND VERIFIED (probes; earlier 21/21 MFA run) |
| RBAC | 55 admin pages each wrap data in `guard(permission)`; 87 admin API routes are built by the shared admin handler (test enforces no hand-rolled route); the five admin pages without `guard` are sign-in, invite, reset and account pages, which validate the session themselves | COMPLETED AND VERIFIED |
| Authorization sweep | 171 route/method pairs: anonymous never 2xx on non-public routes, customer never allowed on `/api/admin`, state-changing calls without or with a foreign Origin refused | COMPLETED AND VERIFIED: "no findings" |
| Server Actions | The code base has none (`"use server"` appears nowhere); all mutations are API routes covered by the sweep | COMPLETED AND VERIFIED (N/A) |
| CSRF | Origin check on state-changing requests (sweep) | COMPLETED AND VERIFIED |
| Brute force | Per-account and per-address limits, admin 10 / 15 min (probe) | COMPLETED AND VERIFIED |
| SQL injection | Prisma parameterised; raw queries use tagged templates; injection strings probed | COMPLETED AND VERIFIED |
| XSS | React escaping; reflected-XSS strings probed; no raw HTML sinks found by probes | COMPLETED AND VERIFIED (probe level) |
| Open redirect | No request parameter is used as a redirect target (searched `next/redirect/returnTo/callback`) | COMPLETED AND VERIFIED (static) |
| SSRF | No server-side fetch of user-supplied URLs; outbound calls go to fixed Stripe/PayPal hosts; PayPal `cert_url` must be https `*.paypal.com` | COMPLETED AND VERIFIED (static + unit) |
| CORS | No CORS headers are emitted (test asserts it) | COMPLETED AND VERIFIED |
| Headers | HSTS (2 y, includeSubDomains), nosniff, X-Frame-Options DENY, Referrer-Policy, Permissions-Policy, COOP | COMPLETED AND VERIFIED (probes) |
| Request size | Webhook cap 256 KB counted while streaming; XLSX upload cap 2 MB with inflate ceilings | COMPLETED AND VERIFIED |
| Uploads | XLSX reader is dependency-free, limits every axis (zip bomb ceiling, no macros/zip64) | COMPLETED AND VERIFIED (unit) |
| Licence keys | Encrypted at rest with `ENCRYPTION_KEY`; reveal audited; never emailed or logged | COMPLETED AND VERIFIED (integration) |
| Data isolation | Another customer's order/payment/invoice answers 404; invoice links are signed tokens | COMPLETED AND VERIFIED (integration + probes) |
| Audit log | Append-only (DB triggers) | COMPLETED AND VERIFIED (integration) |
| Env validation | `deploy:check-env`, `loadConfig` fails closed with variable names only | COMPLETED AND VERIFIED (unit) |
| Secrets | Error text from the mail provider now scrubbed (see fix log) | COMPLETED AND VERIFIED |

## Gaps

| Item | Status | Notes |
|---|---|---|
| Content-Security-Policy | IMPLEMENTED, NOT ENFORCED | Sent as `Content-Security-Policy-Report-Only` with `'unsafe-inline'` scripts. Zero violations on public pages; pages behind sign-in, Stripe/PayPal flows and other browsers were not observed. Enforcing blind could break checkout, so it is a decision for a staging period |
| Zod validation | NOT IMPLEMENTED (deliberately) | Validation is hand-written (`commerce/validation.ts`, `admin/parse.ts`) and exercised by tests. Adding Zod means a new dependency and a rewrite of working code; no vulnerability was found that Zod would fix |
| Breached-password check | NOT IMPLEMENTED | Blocked on an owner decision (B11 in the earlier audit) |
| Customer account deletion | NOT IMPLEMENTED | Retention is a legal decision |
| Rate limiting behind a proxy | REQUIRES DEPLOYMENT CHECK | `TRUSTED_PROXY_HOPS` must be right on Vercel; Admin > Configuration compares it |
| Production behaviour on Vercel | REQUIRES DEPLOYMENT | Everything above ran on local throw-away databases |

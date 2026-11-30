# Authentication and authorization (phase 5)

Customer accounts, administrator accounts and role-based access control. **Commerce is untouched**: signing in does not enable ordering, and `COMMERCE_ENABLED=false` still blocks carts, checkout, orders, payments and fulfilment for everyone.

## Architecture

No authentication framework was added. The project already had scrypt hashing and token hashing built on `node:crypto`, a route pipeline (`src/server/commerce/http.ts`) and repositories, so sessions are a small amount of code on top of those and there is nothing to migrate or keep patched. Nothing cryptographic is hand-rolled: scrypt, SHA-256, `randomBytes` and `timingSafeEqual` are Node's.

```
Browser (cookie) -> route() gates -> handlers (services/authHandlers.ts) -> auth services (src/server/auth) -> repositories/auth.ts -> Prisma -> PostgreSQL
```

| File | Role |
| --- | --- |
| `auth/types.ts`, `permissions.ts`, `authorization.ts` | identity types, the role to permission map, the single `authorize()` verdict and the `requireAuthenticatedCustomer / requireAdmin / requirePermission` helpers |
| `auth/session.ts`, `authenticate.ts`, `cookies.ts` | issue / resolve / revoke sessions; cookie to Session; cookie attributes |
| `auth/customer.ts`, `admin.ts` | use cases: register, sign in/out, verify, forgot/reset, change password; admin creation and sign-in |
| `auth/policy.ts`, `password.ts` | email and password rules; scrypt wrapper |
| `auth/email.ts` | email boundary (no provider) |
| `repositories/auth.ts`, `cartMerge.ts` | persistence, atomic token spending, cart association |

## Identity classes and RBAC

Two separate identity tables: `Customer` and `AdminUser`. They never mix (the same email can exist in both), have separate cookies, separate sign-in endpoints and different session lifetimes. A customer cannot become an administrator by any request; a role is not a column a customer endpoint can write.

| Role | Permissions |
| --- | --- |
| `admin` | catalogue read/write, pricing read, supplier read, orders read/manage, customers read/manage, licences read/manage |
| `super_admin` | everything: also pricing write, supplier write, settings manage, admins manage |

Permissions: `catalogue:read|write`, `pricing:read|write`, `supplier:read|write`, `orders:read|manage`, `customers:read|manage`, `licences:read|manage`, `settings:manage`, `admins:manage`. The map lives in code (`permissions.ts`), so changing what a role means is a reviewed change. An administrator session with an unknown or missing role holds no permission (fails closed).

A route declares `auth: "customer" | "admin" | "none"` and, for admin routes, `permission: "orders:manage"`. Results: no session `401`; wrong identity class or missing permission `403`. This runs before the body is read. `GET /api/admin/*` paths with no route of their own hit a catch-all that authenticates first and then answers 404, and a test sweeps every route file under `/api/admin` and `/api/customer` to prove anonymous callers get `401`.

Currently permission-guarded: `POST /api/customers` (`customers:manage`), `POST /api/fulfilment` (`licences:manage`), `GET /api/admin/customers` (`customers:read`), `GET /api/admin/me` (any administrator).

## Sessions

- 256-bit random token from `randomBytes`, sent only in a `Set-Cookie`. The database stores **only its SHA-256** (`AuthSession.tokenHash`), so reading the database does not yield a usable login. A high-entropy token needs a fast hash, not a slow one.
- Customers: 30 days absolute, 7 days idle (sliding, refreshed at most once a minute). Administrators: 8 hours absolute, 30 minutes idle. The absolute limit is never extended.
- A session is rejected if revoked, expired, idle too long, belongs to the other identity class, or its account is suspended / disabled.
- **Rotation / fixation**: every sign-in issues a new token and revokes any session cookie the browser presented; a cookie value chosen by an attacker is never adopted. Changing a password revokes all sessions and issues a fresh one to the requester. A password reset revokes all sessions. Changing an administrator's role or disabling them revokes their sessions.
- **Logout** sets `revokedAt` in the database and clears the cookie; a copied cookie stops working.
- No IP address or user agent is stored (not needed yet; add with a stated purpose if a session list is built).
- `purgeEndedSessions()` is provided for a scheduled clean-up job (not scheduled yet).

## Cookies

`__Host-lh_session` (customers, `SameSite=Lax`) and `__Host-lh_admin` (administrators, `SameSite=Strict`), both `HttpOnly; Path=/; Secure`, no `Domain`. Secure and the `__Host-` prefix apply when `NEXT_PUBLIC_SITE_URL` is https or `NODE_ENV=production`; on `http://localhost` development the plain names `lh_session` / `lh_admin` are used. The browser never receives a session token in page data or JSON.

## Passwords

scrypt, N=32768, r=8, p=3, 16-byte random salt, 64-byte key (an OWASP-listed equivalent; ~32 MiB per hash), stored as `scrypt$N$r$p$salt$hash`. The parameters travel with each hash, so they can be raised later: older hashes still verify and are re-hashed at the next sign-in (`passwordNeedsRehash`). Phase 4 used N=16384, r=8, p=1; this phase raised it (the one phase-4 assertion that pinned the old string was updated for that). Argon2id would be a fine alternative but needs a native dependency; Node's scrypt avoids one. Passwords are NFKC-normalized, compared with `timingSafeEqual`, and an unknown account still performs a dummy scrypt so timing does not reveal which emails exist. Hashes are never returned or logged (log redaction by key name also applies).

**Policy** (length over composition): 12 to 128 characters, spaces and any Unicode allowed, no required character classes; rejected: control characters, one repeated character, a short list of common passwords, and your own email or name. Not yet done: a breached-password lookup.

## Email normalization

Trimmed and lower-cased, nothing else (dots and `+tags` are not rewritten). `User@Example.com` and `user@example.com` are one account, enforced by the application and by `CHECK ("email" = lower("email"))`. Characters only legal in quoted local parts (`< > " , ; ( ) [ ] \`) are rejected.

## Registration, sign-in, enumeration

- Register: `POST /api/auth/register {email, name, password}`; extra fields (role, isAdmin, emailVerified, status, id, ...) are rejected with a 400. The new customer is signed in and a verification email is sent. It does not touch commerce.
- Sign-in failures (unknown account, wrong password, suspended, deleted, no password) return an identical `401 invalid_credentials`.
- Forgot-password returns the same `202` for any well-formed address. Resend-verification requires a session.
- **Known residual enumeration**: registering an address that already has an account returns `409 email_taken`. This was chosen because the product requirement is that registration signs the customer straight in, which cannot be done for an existing account without saying so. It is the main reason registration must be rate-limited (below). The stricter alternative is a registration that always answers "check your email".

## Email verification and password reset

Both use a 256-bit one-time token. Only its SHA-256 is stored (`EmailVerificationToken`, `PasswordResetToken`); expiry is 24 hours and 1 hour; a token is spent by one conditional `UPDATE ... WHERE usedAt IS NULL AND expiresAt > now`, so concurrent use succeeds exactly once. Requesting a new token invalidates earlier ones. Verification is a `POST` (a mail scanner opening a link cannot spend it); the browser pages read the token from the URL **fragment** (`/reset-password#token=...`), which is never sent to a server, logs or a Referer, and remove it from the address bar. A weak new password does not spend the reset token. A successful reset changes the hash, marks the address verified (the mailbox was just proven), and revokes every session.

**Email delivery is a stub.** `auth/email.ts` defines `sendVerificationEmail` / `sendPasswordResetEmail`. In production the default sender drops the message and logs only that it did (never the token). Tests inject `MemoryEmailSender`. Under `next dev` only, tokens are readable at `GET /api/dev/outbox` (404 in every other environment). No provider is connected; until the email phase, real customers cannot receive links.

## Customer account API

`GET/PATCH /api/customer` (name, phone, country only; role, status, email, verification, ids and anything unknown are refused by name), `POST /api/customer/password`, `GET/POST /api/customer/addresses`, `PATCH/DELETE /api/customer/addresses/[id]` (max 20 per customer). The customer id always comes from the session; a body field naming another customer is rejected, and another customer's address, order or payment answers `404`, identical to a missing one.

## Administrators

No public endpoint creates an administrator. The only way is the operator command:

```
npm run admin:create -- --email boss@example.com --name "Boss" --role super_admin
```

It prompts for the password twice with echo off (or `--password-stdin`), shows the database host/port/name (never credentials), asks you to retype the email to confirm (`--yes` skips only that), validates with the API's rules, stores only the scrypt hash, creates exactly the named role, refuses an existing email, and never prints the password. Run it against the intended database via `DATABASE_URL`. `db:seed` never creates administrators or customers. Use a unique, long password for the first super admin. Further administrators are invited from the Admin users page, and administrators can use two-step verification (TOTP): see "Administrator lifecycle" in docs/ADMIN.md.

Administrators sign in at `POST /api/admin/auth/login` (UI: `/admin/login`) and use the administration application at `/admin` (`docs/ADMIN.md`). `GET /api/admin/customers` is now the paged admin list (`{ data, meta }`), replacing the phase 5 cursor list.

## Anonymous cart to account

The browser basket (localStorage) is unchanged. A server cart held by an anonymous token is associated at sign-in when the request carries `x-cart-token`, by these rules:

1. No anonymous cart, or an empty one: nothing to merge; its token is retired.
2. Customer has no open cart: the anonymous cart is adopted whole.
3. Both have lines: merged into the customer's cart. A product in only one cart is kept; the **same product takes the larger quantity (never the sum)**, capped at 99, so a basket synced from two devices does not double. The winning line keeps its own price snapshot (ties: the newer snapshot, then the customer's). Differences are reported (`quantity_combined`, `price_differs`).
4. Different currencies: not merged; the anonymous cart is left intact and still usable; outcome `currency_conflict`.
5. After merging, every line is re-checked against the catalogue: lines that are no longer orderable or whose price moved are **kept and flagged** in the response, never dropped. While commerce is off every line is flagged `not_orderable`.

The merge is one transaction with both carts locked in id order; the anonymous cart becomes `abandoned` with its token hash removed (rows are kept). Results do not depend on order or on which request ran first. Server carts can only be created while commerce is on, so with the switch off there is nothing to merge in practice.

## CSRF

Every non-GET request must carry an `Origin` equal to `NEXT_PUBLIC_SITE_URL` (missing or different: `403 origin_not_allowed`) and `Content-Type: application/json` (so an HTML form cannot post). Session cookies are `SameSite=Lax` / `Strict`. No GET changes state. Tests cover login, logout, register, forgot/reset, verify, password change, profile, address and admin mutations with cross-origin, absent and look-alike origins. No CSRF library was needed. `NEXT_PUBLIC_SITE_URL` must be set correctly in every environment or all mutations are refused.

**Cross-site browser requests are refused explicitly** (final audit A2): any request to a `route()` endpoint, read or write, that carries `Sec-Fetch-Site: cross-site` answers `403 cross_site_not_allowed` before authentication, so the read endpoints no longer depend only on the absence of CORS headers and `SameSite` cookies. Clients that send no such header (curl, server-to-server, scheduler calls) are not affected, and are still held to the Origin check on writes. A test fails if any source file sets an `Access-Control-Allow-*` header or a `SameSite=None` cookie.

**Request bodies are capped while they are read** (final audit S6): `readJson` refuses a declared `Content-Length` over the cap before reading, and otherwise stops reading at the cap, so an oversized body is never buffered (default 16 KB; the import endpoints raise it deliberately).

**Registration honeypot** (final audit S3): the register form carries a hidden `website` field. A request that fills it is refused with the same `400 invalid_request` as any bad body and creates no account. It is a cheap filter, not a CAPTCHA; a human-verification challenge (Turnstile or similar) needs an account with a provider and is listed in `docs/EXTERNAL-SETUP.md`.

## Security headers

`next.config.ts` sets `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy` and HSTS on all routes, and `no-referrer` + `no-store` on the token pages. A **report-only** Content-Security-Policy (`src/server/security/csp.ts`) is sent on every route, with reports to `POST /api/csp-report` (sanitised, logged, no database). It enforces nothing yet; switching to enforcing, and later to a nonce or hash policy that drops `'unsafe-inline'` for scripts, are separate steps (docs/SECURITY-AUDIT.md).

## Rate limiting

Implemented in `src/server/rateLimit.ts` and declared per route: sign-in (per address and per email, administrators in their own buckets), registration, forgot / reset password (per address, forgot also per email), verify-email (20 per hour per address), resend-verification (5 per hour per account and 20 per hour per address) and password change (10 per hour per account); the last three have their own buckets, separate from password reset. The limiters, defaults, keys, operation and the `TRUSTED_PROXY_HOPS` requirement are in [COMMERCE-SLICE.md](COMMERCE-SLICE.md#rate-limiting). Still open: alerting on admin sign-in failures and exponential back-off.

## Environment

No signing secret: session tokens are random and stored hashed. Auth reads `NEXT_PUBLIC_SITE_URL` (Origin check, cookie `Secure`; it must equal the origin the site is served from, or every write including sign-in is refused and logged as `request.origin_refused`), `DATABASE_URL`, `NODE_ENV`, and optionally `RATE_LIMITS` and `TRUSTED_PROXY_HOPS`. Nothing secret is `NEXT_PUBLIC_*`.

## Migration

`20261027000000_auth_foundation` is additive: enums `AdminRole`, `AdminStatus`; `Customer.passwordChangedAt`; tables `AdminUser`, `AuthSession`, `EmailVerificationToken`, `PasswordResetToken`; unique token hashes, indexes, cascading foreign keys; CHECKs (lower-case emails, exactly one session owner, expiry after creation). Its only data statement lower-cases `Customer.email` (a no-op for rows the application wrote; if two rows differ only by case it stops loudly: merge them by hand). Tested from a clean database and by upgrading a seeded database (38 reference products unchanged, seed idempotent). Rollback SQL is in the migration header.

## Later phases

Alerting on sign-in abuse; real email provider; breached-password check; CSP; email change flow; customer session list / "sign out everywhere" UI (administrators have one); scheduled session purge; GDPR export/deletion.

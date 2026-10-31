# 06 — API and database exposure

**Question answered here:** can the backend APIs and the database be reached or misused by anything other than the
LicenseHub frontend, and is every endpoint protected as intended?

**Method.**
1. **Static inventory.** A script read all 69 route files (95 endpoint and method pairs) and pulled the declared gates of each handler from `src/server/services/handlers.ts`, `authHandlers.ts` and `src/server/admin/api.ts`: caller class, RBAC permission, rate limit, and commerce gate.
2. **Live probe.** Every endpoint was called against a production build (`next start`, seeded PostgreSQL) as four callers: anonymous without `Origin`, anonymous with the site `Origin`, a signed-in customer, and a signed-in **`admin`** (not `super_admin`), so that super-admin-only permissions are exercised too.
3. **Cross-origin, method and framework probes.** CORS preflight, cross-site reads with a valid cookie, method override, `PUT`/`HEAD`, the Next.js image optimiser, Server Action POSTs, the known proxy-bypass header, and a forged admin cookie.
4. **Database review.** Connection handling in code, migrations (roles, grants, triggers), and the live settings of the development database.

## 1. The protection model (and what cannot be promised)

**An HTTP API that the site's own JavaScript calls cannot be made reachable only from that frontend.** Every request a
browser makes can be replayed with curl or a bot, and every header (`Origin`, `Referer`, `Sec-Fetch-*`, `User-Agent`) can be
forged by a non-browser client. "Frontend-only" is therefore achieved by layers, each with a different job:

| Layer | Stops | Status |
|---|---|---|
| **Authentication and authorisation on every endpoint** | Anyone reading or changing data they are not entitled to, whatever client they use | **In place.** Verified on all 95 endpoints (section 3) |
| **Browser same-origin rules**: `Origin` check on writes, `SameSite` cookies, no CORS headers | *Other websites* using a visitor's browser and session to call the API (CSRF, cross-site reads) | **In place.** Verified (section 4) |
| **Rate limits and bot management** | Scripts and bots hammering the public endpoints | In-app on sign-in, password, payment and reveal. **Missing at the edge** ([05 S1–S3](05-security-abuse-protection.md)) |
| **Network restriction**: origin reachable only through the CDN/WAF, admin API restricted, database on a private network | Direct access that skips the edge controls | **Not configured.** This is deployment work (A1, A3, D3) |
| **Least-privilege database credentials** | A compromised app process rewriting audit logs or the schema | **Not provisioned** (D1) |

The database itself is never reachable from the browser. Only server code holds `DATABASE_URL`, and an architecture
test fails if a `NEXT_PUBLIC_*` variable could expose it, or if client code imports the server layer or Prisma.

## 2. Findings

### API

| # | Sev | Finding | Evidence | Fix |
|---|---|---|---|---|
| **A1** | **High** (deploy) | **The origin server is reachable directly, which bypasses the CDN/WAF.** `next start` listens on all interfaces (`*:3000`, verified). Anyone who finds the origin IP skips every edge protection (bot management, edge rate limits, WAF). They also control `X-Forwarded-For`, so per-address rate limits ([R1](02-review-findings.md)) become meaningless. | `lsof` on the running build | Allow inbound traffic **only** from the CDN/proxy (security group or firewall on the provider's IP ranges, or a private network behind a load balancer). Add origin authentication: an authenticated-origin-pull certificate, or a secret header that the CDN adds and `src/proxy.ts` checks on every request. Never publish the origin IP in DNS. |
| **A2** | Medium | **Read endpoints do not check that the request is same-site.** A cross-site `GET /api/customer` with a valid cookie gets 200 and data (verified). Browsers still protect users today, because no `Access-Control-Allow-*` header is ever sent (verified on every probe) and `SameSite=Lax` cookies are not attached to cross-site `fetch`. But this protection is implicit: one future CORS header or `SameSite=None` cookie would open every read. | Probe "cross-site GET" | Reject `/api/*` requests whose `Sec-Fetch-Site` is `cross-site` (except the webhook). Add a test asserting that no API response sets `Access-Control-Allow-Origin` and that the session cookies stay `Lax`/`Strict`. |
| **A3** | High (deploy) | **The admin API is public.** `/api/admin/*` and `/admin` are reachable from the internet, protected by password only (no MFA). This repeats [05 S4](05-security-abuse-protection.md) because it is the most valuable target. | Probe: reachable anonymously, then 401 | Restrict at the edge (IP allow-list, VPN or Zero-Trust access), and add MFA. |
| A4 | Low | **Public endpoints by design.** Sign-in, registration, password and verification flows, `GET /api/auth/session`, `GET /api/catalogue/lookup`, the anonymous cart (token in `X-Cart-Token`, gated off today) and the payment webhook are public on purpose. Of these, `catalogue/lookup` and the cart have **no rate limit**. | Table below | Edge limits ([05 S1](05-security-abuse-protection.md)). Add an in-app limit on `POST /api/cart` before commerce ([05 S10](05-security-abuse-protection.md)). |
| A5 | Low | **The payment webhook must stay public**, so its only credential is the HMAC signature (verified first, replay ledger). No provider IP allow-list is documented. | `handlers.ts` webhook | Also allow-list the provider's published webhook IP ranges at the edge. Keep the 256 KB cap and fix the buffering ([05 S6](05-security-abuse-protection.md)). |
| A6 | Low | **Response contents.** Public payloads were checked for internal fields (supplier, cost, rights, key ciphertext, fingerprints, tax class, hashes, credentials) in the product page HTML and RSC data: none were found. `catalogue/lookup` returns `sku` and `priceBasis`, which the UI uses. `GET /api/customer` and `/api/auth/session` return only the customer's own email, name, phone, country, verification flag and created date. `/api/admin/me` returns the admin's role and permissions (used by the UI). | Probe output | Add a test that pins the public `ProductView` key allow-list, so a new internal column cannot leak by accident. |
| A7 | Info | **Verified safe:** unsupported methods and `X-HTTP-Method-Override` → 405. `OPTIONS` → 204 with no CORS headers. Cross-origin admin `PATCH` with a valid admin cookie → 403. An admin cookie on a customer API → 401 (separate audiences). A forged admin cookie on `/admin/*` → redirect to sign-in (the page checks the database). The `x-middleware-subrequest` proxy-bypass header has no effect (Next 16.4.3, and the proxy is not the authorisation anyway). The image optimiser refuses remote URLs and widths outside the allowed set. Posting a fake `Next-Action` → 400 (there are no Server Actions). `/api/dev/outbox` → 404 in production. | Probe output | None |

### Database

| # | Sev | Finding | Evidence | Fix |
|---|---|---|---|---|
| **D1** | **High** | **One all-powerful database credential.** The app uses the same `DATABASE_URL` for migrations and at runtime, and no migration creates roles or grants (`grep GRANT/REVOKE/CREATE ROLE` over `prisma/migrations`: none). The audit log's "append-only" guarantee is a trigger (`20261028000000_admin_audit`), and the role that owns the table can simply drop that trigger. In development the app connects as a **superuser** (verified `rolsuper = true`). | Migrations; live `pg_roles` | Separate roles: a **migrator** (owns the schema, used only by CI for `prisma migrate deploy`) and an **app** role with DML only, no `TRUNCATE`, and no `UPDATE`/`DELETE` on `AdminAuditLog` and `LicenceAccessLog`. Sample SQL below. Run the integration tests once as the app role to confirm the grants. |
| **D2** | **High** (deploy) | **No TLS requirement for database connections.** Nothing in code sets `ssl`, so encryption depends entirely on `sslmode` in the URL. A URL without it connects in plaintext. The dev database runs with `ssl = off` (fine on loopback). | `src/server/db/prisma.ts`; `SHOW ssl` | Use `sslmode=verify-full` with the provider's CA in production, and refuse to start in production when the URL lacks it. |
| **D3** | **High** (deploy) | **The database's network exposure is not specified anywhere.** No doc states that the database must not be internet-reachable. The dev database correctly listens on loopback only (verified `listen_addresses = localhost`). | `docs/DATABASE.md` has no network section | Put it in a private subnet with no public IP, inbound only from the app's network, human access via a bastion, SSM or VPN only, and no `0.0.0.0/0` rule. Disable public endpoints on managed services. |
| D4 | Medium | **No pool size, statement timeout or connection timeout.** `statement_timeout = 0` (verified). The pg pool default is 10 connections. A slow query or a flood can tie the pool up indefinitely (transactions do have a 15 s timeout). | `prisma.ts`; `SHOW statement_timeout` | `ALTER ROLE licensehub_app SET statement_timeout = '5s'`, `idle_in_transaction_session_timeout = '10s'`. Set the pool `max` explicitly in `new PrismaPg({ connectionString, max })` to fit the database's connection limit (100 here) across all instances. |
| D5 | Medium | **Secrets live together.** `DATABASE_URL` and `ENCRYPTION_KEY` sit in the same process environment, so one leak of the app environment exposes both the data and the key that decrypts licence keys. | `.env.example` | Keep both in a secret manager. Move the licence-key encryption key to a KMS (envelope encryption, roadmap §10b). Rotate the database password. The build no longer needs `DATABASE_URL`, so keep it out of the build stage. |
| D6 | Medium | **Personal data is stored in plain columns** (emails, names, phone numbers, addresses). Licence keys are encrypted by the app; nothing else is. | Schema | Turn on provider storage encryption and encrypted backups (with point-in-time recovery). Define retention and deletion (GDPR export and delete is on the checklist). |
| D7 | Low | **No database-side monitoring** of connections, slow queries or DDL. | — | `pg_stat_statements`, `log_connections`, alerts on superuser or migrator logins outside deploys, and `pgaudit` for DDL if available. |
| D8 | Info | **Verified safe:** all SQL is parameterised (no `$queryRawUnsafe`, `$executeRawUnsafe` or `Prisma.raw`). `.env*` files, `.dev-db/` and `/generated` are git-ignored. The Prisma client is created lazily and never during build. | grep; `.gitignore` | None |

**Sample least-privilege setup (D1, D4).** Adapt names to your environment, and apply it by hand or as a reviewed migration run by the migrator:

```sql
CREATE ROLE licensehub_migrator LOGIN PASSWORD '<from secret manager>';
CREATE ROLE licensehub_app      LOGIN PASSWORD '<from secret manager>';
ALTER SCHEMA public OWNER TO licensehub_migrator;   -- tables created by migrate deploy are owned by the migrator
GRANT CONNECT ON DATABASE licensehub TO licensehub_app;
GRANT USAGE ON SCHEMA public TO licensehub_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO licensehub_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO licensehub_app;
ALTER DEFAULT PRIVILEGES FOR ROLE licensehub_migrator IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO licensehub_app;
ALTER DEFAULT PRIVILEGES FOR ROLE licensehub_migrator IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO licensehub_app;
REVOKE UPDATE, DELETE ON "AdminAuditLog", "LicenceAccessLog" FROM licensehub_app;   -- append-only, enforced by grants as well as the trigger
ALTER ROLE licensehub_app SET statement_timeout = '5s';
ALTER ROLE licensehub_app SET idle_in_transaction_session_timeout = '10s';
```

Runtime uses `licensehub_app`; CI uses `licensehub_migrator` only for `npm run db:migrate`; nobody uses the superuser day to day.

## 3. Endpoint inventory (generated from code, verified live)

Live statuses come from the probe. 401 = sign-in required. 403 = forbidden; for "no Origin" requests it means the
cross-site write was refused. 400 = gates passed, and the empty probe body was refused by the strict parser. 404 = the
probe id does not exist (the gates passed). 503 = the commerce switch is off. "–" = not probed for that caller
(sign-in and sign-out routes). **Result: 0 violations.** Every admin endpoint returned 401 to anonymous callers and 403
to customers. Every customer endpoint returned 401 to anonymous callers and to administrators. Every mutation without
`Origin` returned 403, except the webhook, which carries no `Origin` by design and is refused with 503 while commerce is off. The `admin` role got 403 on all 16 super-admin-only endpoints.

#### Public, customer and provider endpoints (34)

| Method | Path | Caller | Rate limit | Commerce gate | Live: no Origin / anon / customer / admin |
|---|---|---|---|---|---|
| POST | `/api/admin/auth/login` | Public | adminLogin/address + account/input | open | 403 / 400 / – / – |
| POST | `/api/admin/auth/logout` | Public | – | open | 403 / 200 / – / – |
| POST | `/api/auth/forgot-password` | Public | password/address + account/input | open | 403 / 400 / 400 / 400 |
| POST | `/api/auth/login` | Public | login/address + account/input | open | 403 / 400 / – / – |
| POST | `/api/auth/logout` | Public | – | open | 403 / 200 / – / – |
| POST | `/api/auth/register` | Public | register/address | open | 403 / 400 / – / – |
| POST | `/api/auth/resend-verification` | Customer | – | open | 403 / 401 / 202 / 401 |
| POST | `/api/auth/reset-password` | Public | password/address | open | 403 / 400 / 400 / 400 |
| GET | `/api/auth/session` | Public | – | open | 200 / 200 / 200 / 200 |
| POST | `/api/auth/verify-email` | Public | password/address | open | 403 / 400 / 400 / 400 |
| DELETE | `/api/cart` | Public | – | gated | 403 / 503 / 503 / 503 |
| GET | `/api/cart` | Public | – | gated | 503 / 503 / 503 / 503 |
| POST | `/api/cart` | Public | – | gated | 403 / 503 / 503 / 503 |
| GET | `/api/cart/check` | Public | – | gated | 503 / 503 / 503 / 503 |
| POST | `/api/cart/items` | Public | – | gated | 403 / 400 / 400 / 400 |
| DELETE | `/api/cart/items/[productId]` | Public | – | gated | 403 / 503 / 503 / 503 |
| PATCH | `/api/cart/items/[productId]` | Public | – | gated | 403 / 400 / 400 / 400 |
| GET | `/api/catalogue/lookup` | Public | – | n/a (no route()) | 200 / 200 / 200 / 200 |
| GET | `/api/customer` | Customer | – | open | 401 / 401 / 200 / 401 |
| PATCH | `/api/customer` | Customer | – | open | 403 / 401 / 400 / 401 |
| GET | `/api/customer/addresses` | Customer | – | open | 401 / 401 / 200 / 401 |
| POST | `/api/customer/addresses` | Customer | – | open | 403 / 401 / 400 / 401 |
| DELETE | `/api/customer/addresses/[id]` | Customer | – | open | 403 / 401 / 404 / 401 |
| PATCH | `/api/customer/addresses/[id]` | Customer | – | open | 403 / 401 / 400 / 401 |
| POST | `/api/customer/password` | Customer | password/session | open | 403 / 401 / 400 / 401 |
| GET | `/api/dev/outbox` | Public | – | open | 404 / 404 / 404 / 404 |
| GET | `/api/orders` | Customer | – | gated | 401 / 401 / 503 / 401 |
| POST | `/api/orders` | Customer | – | gated | 403 / 401 / 400 / 401 |
| GET | `/api/orders/[id]` | Customer | – | gated | 401 / 401 / 503 / 401 |
| GET | `/api/orders/[id]/licences` | Customer | – | open | 401 / 401 / 404 / 401 |
| POST | `/api/orders/[id]/licences/[assignmentId]/reveal` | Customer | reveal/session | open | 403 / 401 / 503 / 401 |
| POST | `/api/payments` | Customer | payment/session | gated | 403 / 401 / 400 / 401 |
| GET | `/api/payments/[id]` | Customer | – | gated | 401 / 401 / 503 / 401 |
| POST | `/api/payments/webhook/[provider]` | Payment provider (HMAC) | – | gated | 503 / 503 / 503 / 503 |

#### Admin endpoints (61): all `auth: admin`, live result anon 401 / customer 403 on every row

| Method | Path | Permission | Live as `admin` role |
|---|---|---|---|
| DELETE | `/api/admin/[...path]` | any admin (404 fallback) | 404 |
| GET | `/api/admin/[...path]` | any admin (404 fallback) | 404 |
| PATCH | `/api/admin/[...path]` | any admin (404 fallback) | 404 |
| POST | `/api/admin/[...path]` | any admin (404 fallback) | 404 |
| GET | `/api/admin/admin-users` | `admins:read` | 403 |
| PATCH | `/api/admin/admin-users/[id]` | `admins:manage` | 403 |
| GET | `/api/admin/audit` | `audit:read` | 403 |
| GET | `/api/admin/availability` | `catalogue:read` | 200 |
| GET | `/api/admin/categories` | `catalogue:read` | 200 |
| POST | `/api/admin/categories` | `catalogue:write` | 400 |
| DELETE | `/api/admin/categories/[id]` | `catalogue:delete` | 403 |
| GET | `/api/admin/categories/[id]` | `catalogue:read` | 404 |
| PATCH | `/api/admin/categories/[id]` | `catalogue:write` | 400 |
| GET | `/api/admin/configuration` | `settings:read` | 403 |
| GET | `/api/admin/customers` | `customers:read` | 200 |
| GET | `/api/admin/customers/[id]` | `customers:read` | 404 |
| PATCH | `/api/admin/customers/[id]` | `customers:manage` | 400 |
| GET | `/api/admin/dashboard` | `dashboard:read` | 200 |
| GET | `/api/admin/families` | `catalogue:read` | 200 |
| GET | `/api/admin/families/[id]` | `catalogue:read` | 404 |
| PATCH | `/api/admin/families/[id]` | `catalogue:write` | 400 |
| GET | `/api/admin/licence-assignments` | `licences:read` | 200 |
| GET | `/api/admin/licences` | `licences:read` | 200 |
| GET | `/api/admin/licences/[id]` | `licences:read` | 404 |
| POST | `/api/admin/licences/[id]/disable` | `licences:manage` | 400 |
| POST | `/api/admin/licences/import` | `licences:manage` | 400 |
| GET | `/api/admin/me` | any admin (404 fallback) | 200 |
| GET | `/api/admin/orders` | `orders:read` | 200 |
| GET | `/api/admin/orders/[id]` | `orders:read` | 404 |
| GET | `/api/admin/payments` | `payments:read` | 200 |
| GET | `/api/admin/pricing` | `pricing:read` | 200 |
| GET | `/api/admin/products` | `catalogue:read` | 200 |
| POST | `/api/admin/products` | `catalogue:write` | 400 |
| GET | `/api/admin/products/[id]` | `catalogue:read` | 404 |
| PATCH | `/api/admin/products/[id]` | `catalogue:write` | 400 |
| POST | `/api/admin/products/[id]/availability` | `catalogue:write` | 400 |
| POST | `/api/admin/products/[id]/demote` | `catalogue:approve` | 403 |
| POST | `/api/admin/products/[id]/duplicate` | `catalogue:write` | 404 |
| POST | `/api/admin/products/[id]/own-stock` | `supplier:map` | 403 |
| POST | `/api/admin/products/[id]/price` | `pricing:write` | 403 |
| POST | `/api/admin/products/[id]/promote` | `catalogue:approve` | 403 |
| GET | `/api/admin/publishers` | `catalogue:read` | 200 |
| POST | `/api/admin/publishers` | `catalogue:write` | 400 |
| DELETE | `/api/admin/publishers/[id]` | `catalogue:delete` | 403 |
| GET | `/api/admin/publishers/[id]` | `catalogue:read` | 404 |
| PATCH | `/api/admin/publishers/[id]` | `catalogue:write` | 400 |
| GET | `/api/admin/subcategories` | `catalogue:read` | 200 |
| POST | `/api/admin/subcategories` | `catalogue:write` | 400 |
| DELETE | `/api/admin/subcategories/[id]` | `catalogue:delete` | 403 |
| PATCH | `/api/admin/subcategories/[id]` | `catalogue:write` | 400 |
| GET | `/api/admin/supplier-mappings` | `supplier:read` | 200 |
| POST | `/api/admin/supplier-mappings` | `supplier:map` | 403 |
| GET | `/api/admin/supplier-mappings/[id]` | `supplier:read` | 404 |
| PATCH | `/api/admin/supplier-mappings/[id]` | `supplier:map` | 403 |
| POST | `/api/admin/supplier-mappings/[id]/costs` | `pricing:write` | 403 |
| GET | `/api/admin/suppliers` | `supplier:read` | 200 |
| POST | `/api/admin/suppliers` | `supplier:write` | 403 |
| GET | `/api/admin/suppliers/[id]` | `supplier:read` | 404 |
| PATCH | `/api/admin/suppliers/[id]` | `supplier:write` | 403 |
| POST | `/api/customers` | `customers:manage` | 400 |
| POST | `/api/fulfilment` | `licences:manage` | 400 |

## 4. Re-running this check

The two scripts used are kept in [tools/](tools/). `extract-endpoints.mjs` rebuilds the inventory from the code.
`probe-endpoints.mjs` needs a running `next start`, a seeded `npm run db:dev`, and a local `admin`-role account whose
password is in a local file passed as an argument. Re-run both after adding or changing any route, and compare against
the table above.

```bash
node docs/final-audit/tools/extract-endpoints.mjs "$PWD" /tmp/static.json
```

```bash
node docs/final-audit/tools/probe-endpoints.mjs /tmp/static.json /path/to/local-admin-password-file /tmp/live.json
```

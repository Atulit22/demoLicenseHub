# 01 — Architecture and workflows

This is a map of the system. It points to the existing design docs for depth instead of repeating them.

## What the application is

LicenseHub is a storefront and back office for selling software licences (Microsoft, Adobe, Autodesk and others).
Today it is a **catalogue and accounts site with commerce built but turned off**:

| Area | State |
|---|---|
| Storefront (browse, search, filter, compare, wishlist, basket) | Live, reads PostgreSQL |
| Customer accounts (register, sign in, verify email, reset password, addresses) | Built; email is not delivered (no provider) |
| Admin console `/admin` (catalogue, pricing, suppliers, licences, orders, audit) | Built, RBAC + audit log |
| Ordering, payment, fulfilment, licence reveal | Built and tested, **disabled** by `COMMERCE_ENABLED` and missing provider |

## Stack

Next.js 16.4 (App Router, `cacheComponents`, `proxy.ts` instead of middleware) · React 19.3 · TypeScript ·
Tailwind 4 · Prisma 7 with the `pg` driver adapter · PostgreSQL. No external SaaS integrations yet: payment and email
are interfaces with a fake/dev implementation only. Tests use Node's built-in runner; integration tests start a
throw-away PostgreSQL (`embedded-postgres`).

## Layers

```
Browser ──► src/proxy.ts (redirects; admin cookie presence check only)
        ──► src/app/(store)/*        storefront pages (server components, stream under <Suspense>)
        ──► src/app/admin/(console)/* admin pages ── src/server/admin/pageAuth.ts (DB session + permission)
        ──► src/app/api/**/route.ts   one line each: picks a handler

handler  src/server/services/{handlers,authHandlers}.ts, src/server/admin/api.ts
   │      every route goes through route() in src/server/commerce/http.ts:
   │      method → Origin check → authenticate (cookie→DB) → authorize (RBAC) → parse body → commerce switch → rate limit → run
   ▼
domain   src/server/commerce/*  pure rules: money, tax, orderability, order/payment/licence state machines, validation
   ▼
repo     src/server/repositories/*  all Prisma access, transactions, row locks
   ▼
db       src/server/db/prisma.ts (single client, inTransaction with retry) → PostgreSQL (prisma/schema.prisma)
```

Rules enforced by tests (`src/server/architecture.test.ts`): components never import server code or Prisma; every admin
route declares `auth: "admin"` plus a permission. Detail: [PERSISTENCE.md](../PERSISTENCE.md), [COMMERCE-ARCHITECTURE.md](../COMMERCE-ARCHITECTURE.md).

## Directory guide

| Path | Responsibility |
|---|---|
| `src/app/(store)` | Public pages: home, `/products`, `/products/[slug]`, `/categories`, `/publishers[/slug]`, `/compare`, `/wishlist`, `/checkout` (summary only), `/account/*`, auth pages |
| `src/app/admin` | Admin login and console (35 pages: catalogue, families, pricing, availability, suppliers, mappings, inventory, licences + import, orders, payments, customers, admin users, audit, configuration) |
| `src/app/api` | 69 route files: `auth/*`, `customer/*`, `cart/*`, `orders/*`, `payments/*` (+ webhook), `fulfilment`, `catalogue/lookup`, `admin/*`, `dev/outbox` |
| `src/components` | UI by feature: `catalogue`, `home`, `layout`, `basket`, `wishlist`, `compare`, `auth`, `admin` |
| `src/lib` | Client-safe helpers and browser stores (`basket`, `wishlist`, `compare` in localStorage); `lib/catalogue` is the server-only storefront read API |
| `src/server/auth` | Sessions, cookies, passwords (scrypt), RBAC, email boundary |
| `src/server/commerce` | Domain rules, config, HTTP gate, payment provider interface (+ fake), encryption |
| `src/server/admin` | Admin API spec, read queries, parsing, licence CSV import, audit helpers |
| `src/server/repositories` | Prisma access per aggregate |
| `scripts/` | Catalogue pipeline (parse → normalise → validate → diff → approve → import), admin creation, seeding, local DB |
| `data/catalogue/approved` | Approved reference catalogue JSON (seed/import source, not read at runtime) |
| `prisma/` | Schema (30 models) and 8 migrations |

## Data model (short)

- **Catalogue:** `Publisher`, `Category`/`Subcategory`, `ProductFamily` → `ProductVariant` (the sellable unit; status, origin `reference|commercial`, licence type, tax class), `VariantPrice`, `ProductRelation`, `ProductSlugAlias`.
- **Supply:** `Supplier`, `SupplierProduct` (mapping), `SupplierCost`, `SupplierAvailability`.
- **People:** `Customer`, `Address`, `AdminUser`, `AuthSession` (hashed tokens), email/reset tokens.
- **Commerce:** `Cart`/`CartItem` (price snapshot), `Order`/`OrderItem`/`OrderStatusEvent`, `Payment`, `PaymentWebhookEvent` (replay ledger).
- **Licences:** `LicenceInventory` (AES-encrypted key, fingerprint, status), `LicenceAssignment`, `LicenceAccessLog`.
- **Ops:** `AdminAuditLog` (append-only via trigger), `RateLimitBucket`.

Detail: [DATABASE.md](../DATABASE.md).

## End-to-end workflows

**Browse.** Page → `src/lib/catalogue/index.ts` → `getRepository()` (`lib/catalogue/source.ts`) → `storefrontCatalogue.ts` queries PostgreSQL on every request (no cache layer). Client lists (basket, wishlist, compare) hold product ids in localStorage and resolve them via `GET /api/catalogue/lookup`.

**Account.** `POST /api/auth/register|login` → `authHandlers.ts` → scrypt check (constant-time on unknown email) → new session row (SHA-256 of token) → `__Host-lh_session` cookie (HttpOnly, Lax, Secure in prod). Customers 30d absolute / 7d idle; admins 8h / 30min, `SameSite=Strict`. Verify/reset tokens are sent through `EmailSender`; outside `next dev` the sender drops them. Detail: [AUTHENTICATION.md](../AUTHENTICATION.md).

**Admin change.** Page form → `src/lib/admin/client.ts` → `/api/admin/*` → `src/server/admin/api.ts` spec (permission) → repository write **and** `AdminAuditLog` row in one transaction. Detail: [ADMIN.md](../ADMIN.md).

**Catalogue pipeline (offline).** `npm run catalogue:reference|validate|diff|approve` builds `data/catalogue/approved/*.json`; `db:seed` / import writes it to the DB. Detail: `data/catalogue/README.md`.

**Order → licence (disabled).** Server cart (`/api/cart*`, anonymous token or customer) → `POST /api/orders` (Idempotency-Key; prices/tax from DB; keys reserved with `FOR UPDATE SKIP LOCKED`) → `POST /api/payments` (provider checkout) → signed webhook `/api/payments/webhook/[provider]` (ledger dedupes) → `fulfilOrder` assigns reserved keys → customer `POST .../reveal` decrypts one key, logged in `LicenceAccessLog`. Detail: [COMMERCE-SLICE.md](../COMMERCE-SLICE.md). The storefront UI does **not** call the server cart or order APIs yet; the basket is local-only and checkout is a read-only summary.

## Configuration

All environment variables are documented in `.env.example` and read in `src/server/commerce/config.ts`. Commerce
fails closed: it is on only when `COMMERCE_ENABLED=true` **and** every payment, tax, encryption and URL variable is set.
`NEXT_PUBLIC_SITE_URL` is also required for **every** mutating request (Origin check), including sign-in.

## Commands

| Command | Purpose |
|---|---|
| `npm run db:dev` | Start a local PostgreSQL and write `DATABASE_URL` to `.env.local` |
| `npm run db:migrate` / `db:seed` | Apply migrations / load approved catalogue |
| `npm run admin:create -- --email … --role super_admin` | First administrator (no public admin sign-up) |
| `npm run typecheck` / `lint` / `build` | Static checks and production build |
| `npm run catalogue:test` | Unit tests (no DB) |
| `npm run test:integration` | Integration tests against a throw-away PostgreSQL |

# Administration

The internal LicenseHub back office, at `/admin`. It manages the catalogue, pricing, suppliers and their mappings,
and gives read access to customers, orders, payments and licence inventory. It is built for what exists **today**:
commerce is off, no supplier or payment provider is connected, there is no licence inventory and there are no orders.
Screens show that honestly (zeros, empty states) and never fill themselves with sample rows.

## Architecture

```
Browser (admin pages, client forms)
  ↓  pages: server components, no Prisma         src/app/admin/(console)/**   (guard(permission) on every page)
  ↓  forms: fetch to /api/admin/*                src/components/admin/*
API route file  → buildAdminApi()                src/app/api/admin/**/route.ts (one line each)
  ↓ gates (commerce/http.ts route())             method → Origin (mutations) → session → permission → strict body parse
  ↓ queries / commands                           src/server/admin/{api,queries,parse,rules,audit,config,paging}.ts
  ↓ repositories (Prisma, one transaction)       src/server/repositories/admin{Audit,Catalogue,Supply,Commerce}.ts
  ↓ PostgreSQL                                   constraints, append-only audit trigger
```

* **Pages never reach the database.** A page calls `guard("permission", …)`, then a function in `server/admin/queries.ts`,
  which checks the permission again before calling a repository. The API handlers use the same query functions, so a
  list means the same thing on screen and over HTTP.
* **A write is one transaction**: the repository loads the row, applies the rule from `server/admin/rules.ts` to it as it
  is *now*, updates it and appends the audit record. If any step fails nothing is kept.
* `src/proxy.ts` redirects a request for `/admin/*` that carries no administrator cookie to the sign-in page. It is an
  optimisation only; it never authorises. Pages and endpoints validate the session in the database on every request.
* The shell is separate from the storefront: `src/app/layout.tsx` is just `<html>`/`<body>`; the storefront chrome is in
  `src/app/(store)/layout.tsx` and the console's in `src/app/admin/(console)/layout.tsx`.
* Important: the **storefront still reads the approved catalogue files**, not these tables. Editing a product here
  changes the commerce database (what carts, orders and the admin see). Storefront content still arrives through the
  catalogue importer (`npm run catalogue:*`). A later phase decides how the two are joined.

## Routes

Pages (all need a signed-in administrator; the permission is what the *page* needs):

| Route | Needs |
| --- | --- |
| `/admin/login` | none (administrators only; customer credentials do not work) |
| `/admin` dashboard | `dashboard:read` |
| `/admin/products`, `/admin/products/[id]` | `catalogue:read` (edit `catalogue:write`, prices `pricing:read`/`pricing:write`) |
| `/admin/families`, `/admin/families/[id]` | `catalogue:read` |
| `/admin/publishers`, `/new`, `/[id]` · `/admin/categories`, `/new`, `/[id]` · `/admin/subcategories` | `catalogue:read` (create `catalogue:write`, new pages) |
| `/admin/pricing` | `pricing:read` |
| `/admin/availability` | `catalogue:read` |
| `/admin/orders`, `/admin/orders/[id]` | `orders:read` |
| `/admin/payments` | `payments:read` |
| `/admin/suppliers`, `/new`, `/[id]` · `/admin/supplier-mappings`, `/new`, `/[id]` | `supplier:read` (`/new` pages `supplier:write` / `supplier:map`) |
| `/admin/customers`, `/admin/customers/[id]` | `customers:read` |
| `/admin/licences`, `/admin/licences/assignments` | `licences:read` |
| `/admin/admin-users` | `admins:read` |
| `/admin/configuration` | `settings:read` |
| `/admin/audit` | `audit:read` |

API (`{ data, meta }` on success, `{ error: { code, message } }` on failure; `meta.requestId` is the correlation id,
taken from a valid `x-request-id` header or generated):

| Endpoint | Permission |
| --- | --- |
| `GET /api/admin/dashboard` | `dashboard:read` |
| `GET /api/admin/products`, `GET /api/admin/products/[id]` | `catalogue:read` |
| `PATCH /api/admin/products/[id]` | `catalogue:write` (status `active` also `catalogue:approve`) |
| `POST /api/admin/products/[id]/price` | `pricing:write` |
| `POST /api/admin/products/[id]/availability` | `catalogue:write` |
| `GET /api/admin/families[/id]`, `PATCH /api/admin/families/[id]` | `catalogue:read` / `catalogue:write` |
| `GET\|POST /api/admin/publishers`, `GET\|PATCH\|DELETE …/[id]` | read / `catalogue:write` / `catalogue:delete` |
| `GET\|POST /api/admin/categories`, `GET\|PATCH\|DELETE …/[id]` | same |
| `GET\|POST /api/admin/subcategories`, `PATCH\|DELETE …/[id]` | same |
| `GET /api/admin/pricing` | `pricing:read` |
| `GET /api/admin/availability` | `catalogue:read` |
| `GET\|POST /api/admin/suppliers`, `GET\|PATCH …/[id]` | `supplier:read` / `supplier:write` |
| `GET\|POST /api/admin/supplier-mappings`, `GET\|PATCH …/[id]` | `supplier:read` / `supplier:map` |
| `POST /api/admin/supplier-mappings/[id]/costs` | `pricing:write` |
| `GET /api/admin/customers`, `GET …/[id]` | `customers:read` |
| `PATCH /api/admin/customers/[id]` (suspend / reinstate) | `customers:manage` |
| `GET /api/admin/orders[/id]` · `/payments` · `/licences` · `/licence-assignments` | `orders:read` · `payments:read` · `licences:read` |
| `GET /api/admin/admin-users`, `PATCH …/[id]` | `admins:read` / `admins:manage` |
| `GET /api/admin/configuration` | `settings:read` |
| `GET /api/admin/audit` | `audit:read` |

Unmatched `/api/admin/*` paths answer 401 / 403 first and only then 404 (`adminFallback`). There is **no** endpoint
that creates an administrator, changes an order, marks a payment paid, creates or assigns a licence key, or changes
`COMMERCE_ENABLED`.

## Permissions and roles

Permissions are `area:action` strings in `src/server/auth/types.ts`; roles map to them in
`src/server/auth/permissions.ts` (code, so changing a role is a reviewed change). This phase added permissions to the
Phase 5 set rather than a second system; the dotted names in the brief map to these (`catalogue.update` →
`catalogue:write`, `config.read` → `settings:read`, `admin_user.update` → `admins:manage`, …).

| Permission | `admin` | `super_admin` |
| --- | :-: | :-: |
| `dashboard:read`, `catalogue:read`, `catalogue:write`, `pricing:read`, `supplier:read`, `orders:read`, `orders:manage`*, `payments:read`, `customers:read`, `customers:manage`, `licences:read`, `licences:manage`* | ✔ | ✔ |
| `catalogue:delete`, `catalogue:approve`, `pricing:write`, `supplier:write`, `supplier:map`, `settings:read`, `settings:manage`*, `admins:read`, `admins:manage`, `audit:read` | – | ✔ |

\* defined, used by the Phase 5 fulfilment / customer endpoints, and not used by any admin screen in this phase.

Rules that are enforced in the database transaction, not in the UI: nobody changes their own role or status; the last
active super administrator cannot be demoted or disabled; administrator changes are serialised (advisory lock) and the
acting administrator's authority is re-read inside the lock; a role or status change ends the target's sessions.

## Workflows

* **Create an administrator**: only `npm run admin:create -- --email … --name "…" --role admin|super_admin` (see
  `docs/AUTHENTICATION.md`). There is no registration route or screen.
* **Edit a product**: `/admin/products/[id]`. Unknown values stay empty. Slug, origin, source, images, tracked stock and
  supplier links cannot be edited; sending them is a 400. A reference product can only be `draft`, `inactive` or
  `discontinued`. Activating a commercial product needs `catalogue:approve`.
* **Pricing**: amounts are typed in major units and sent as whole cents. Three figures are kept apart: the publisher's
  reference price (information), LicenseHub's selling/list price (commercial products only; the server sets
  `priceBasis = licensehub`), and the supplier's cost (append-only history on the supplier mapping). Margin is shown only when
  a tax-exclusive LicenseHub price and a same-currency cost both exist. No VAT rate appears anywhere.
* **Supplier mapping**: create the supplier (starts inactive, no agreement) → an authorised person records that the written
  resale agreement is on file (needs an explicit attestation, audited under their name) → map a supplier SKU to a
  *commercial* product. Whether the product is then "authorised for resale" is decided only by
  `commerce/supplier.ts resaleAuthorised` (mapped + active supplier + confirmed agreement); the screens display it and
  cannot set it. A reference product cannot be mapped.
* **Availability**: restricting (unavailable / out of stock / unknown) is always allowed; in stock / low stock only for a
  commercial product covered by an authorised supplier. Supplier-reported availability is shown separately.
* **Customers**: suspend / reinstate only (suspending revokes their sessions). Nothing is deleted. Credentials and
  tokens are never selected.
* **Licences and orders/payments**: read-only. Keys are never selected (neither ciphertext nor fingerprint) and the list
  shows `••••••••`. There is no add / assign action: stocking comes with the supplier feed; assignment happens only
  inside the fulfilment transaction.

## Audit log

`AdminAuditLog` (migration `20261028000000_admin_audit`): `adminId`, `adminEmail` (copies, no foreign key), `action`,
`entityType`, `entityId`, `correlationId`, `metadata` (JSON), `createdAt`. A trigger refuses `UPDATE` and `DELETE`; the
admin application has no edit or delete path. It is written in the same transaction as the change; a failed change
leaves no record and a failed record rolls the change back. Metadata is the changed fields as `{ from, to }`,
passed through the logger's secret redaction (password, token, key, secret, authorization … by key name), clipped and
capped at 8 KB. Actions are listed in `server/admin/audit.ts`. **Deployment note**: the trigger does not stop `TRUNCATE`,
`DROP` or a superuser; the application's database role must not be granted `DELETE`, `TRUNCATE` or `ALTER` on that table.

Audited: publisher / category / subcategory create, update, delete · family update · product update, status, availability ·
price set / clear · supplier create, update, agreement · mapping create, update · cost add · customer status ·
admin role, status. Reads are not audited.

## Security boundaries

* Authentication: HttpOnly, `SameSite=Strict`, `__Host-` cookie, 8 h absolute / 30 min idle, database-validated per request.
  A customer session on an admin route is 403; none is 401. A disabled administrator is cut off at once.
* CSRF: every mutation needs `Origin` equal to `NEXT_PUBLIC_SITE_URL` and `application/json`.
* Validation: strict allow-lists (`server/admin/parse.ts`); unknown or server-owned fields (`price`, `total`, `origin`,
  `role`, `permissions`, `priceBasis`, …) are rejected by name. Lists accept only known filter values and cap page size at 100.
* Errors never contain SQL, stack traces, paths or secrets (`commerce/errors.ts`); unexpected errors are logged scrubbed.
* Configuration shows states only (`server/admin/config.ts`): never a secret value. `COMMERCE_ENABLED` is read-only here by
  design; turning ordering on is a deployment decision.
* Rate limiting and lockout of the sign-in endpoint are **still not implemented** (see `docs/AUTHENTICATION.md`).

## Intentionally not in this phase

Supplier credentials (none stored, none shown: "Supplier credentials are not configured"), supplier feeds / import, a payment
provider, tax rules, adding or assigning licence keys, order or payment changes, editing images and their rights records, the
catalogue content fields the schema does not have (included, requirements, activation notes, architecture), product
aliases editing, bulk edit / export, MFA, admin creation from the UI.

## Running and testing

```
npm run typecheck && npm run lint && npm run build
npm run catalogue:test      # includes src/server/admin/admin.test.ts (rules, parsers, permission matrix, source-tree rules)
npm run test:integration    # includes src/server/admin/admin.integration.ts and repositories/adminUpgrade.integration.ts
```

The integration tests run the real handlers against throw-away PostgreSQL instances with real session cookies:
401 / 403 on every endpoint, per-role permission enforcement, CSRF, ID substitution and smuggled fields, audit
records and their atomicity, append-only history, secret hygiene, query-count stability and the Phase 5 → 6 upgrade.

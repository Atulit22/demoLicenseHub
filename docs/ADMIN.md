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
* The **storefront reads the same PostgreSQL tables** as the admin (`src/lib/catalogue/source.ts` →
  `server/repositories/storefrontCatalogue.ts`; there is no file fallback). An edit here is visible on the storefront on the
  next request, with no second step. A record is public when it is an un-withdrawn reference listing, or an `active` commercial
  product; `draft`, `pending_review` and `discontinued` commercial records are not shown. Orderability is a separate rule
  (`commerce/variant.ts`). The approved catalogue JSON (`data/catalogue/approved`) is only the seed/import source
  (`npm run db:seed`, `npm run catalogue:*`); `storefront.integration.ts` proves the admin → storefront flow.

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
| `/admin/licences/import` | `licences:manage` |
| `/admin/licences/[id]` (one key's metadata, history, and the Disable action) | `licences:read` (disable `licences:manage`; history shown with `audit:read`) |
| `/admin/inventory` (stock levels per commercial product; low = 10 or fewer available) | `licences:read` |
| `/admin/dashboard` (redirects to `/admin`) | `dashboard:read` |
| `/admin/products/new` | `catalogue:write` |
| promote / demote / own stock panels on `/admin/products/[id]` | `catalogue:approve` · `supplier:map` + `supplier:write` |
| `/admin/admin-users` | `admins:read` |
| `/admin/configuration` | `settings:read` |
| `/admin/audit` | `audit:read` |

API (`{ data, meta }` on success, `{ error: { code, message } }` on failure; `meta.requestId` is the correlation id,
taken from a valid `x-request-id` header or generated):

| Endpoint | Permission |
| --- | --- |
| `GET /api/admin/dashboard` | `dashboard:read` |
| `GET /api/admin/products`, `GET /api/admin/products/[id]` | `catalogue:read` |
| `POST /api/admin/products` (new draft), `POST /api/admin/products/[id]/duplicate` | `catalogue:write` |
| `POST /api/admin/products/[id]/promote`, `.../demote` (body `{ confirm: <slug> }`) | `catalogue:approve` |
| `POST /api/admin/products/[id]/own-stock` (body `{ attestation: true }`) | `supplier:map` and `supplier:write` |
| `POST /api/admin/licences/import` (`mode`: `preview` or `commit`; body up to 1.5 MB) | `licences:manage` |
| `GET /api/admin/licences/[id]` | `licences:read` |
| `POST /api/admin/licences/[id]/disable` (body `{ confirm: true, reason }`) | `licences:manage` |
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
that creates an administrator, changes an order, marks a payment paid, assigns a licence key, or changes
`COMMERCE_ENABLED`. Licence keys can be *added* only through the import below.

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
* **Create / duplicate a product**: `/admin/products/new` makes a *draft commercial* product: the server fixes origin, status and
  availability, so it has no price, no SKU and is invisible to the storefront until priced, backed by an authorised supplier and
  approved. Duplicate copies descriptive content into a new draft in the same family (never SKU, prices, availability, stock,
  images, supplier links or flags). "Publish" = status `active`, "unpublish" = `inactive`, "archive" = `discontinued`: the row and its
  history are kept, and the storefront shows only commercial `active` products.
* **Promote reference → commercial** (`product.promote`): in place, on the same record (same id, slug, aliases, family, details), so there is no second listing. The slug must be typed back as confirmation. The product becomes a commercial *draft* with no price, stock or resale authorisation. **Demote** (`product.demote`) returns it to inactive reference information, only while no order line, licence key, cart line, supplier mapping or LicenseHub price depends on it. "Duplicate" remains a copy into a *new* product.
* **Own stock** (`stock.own`): one transaction that ensures the internal supplier `licensehub-own-stock` (type `internal`, active, agreement attested under the administrator's name) and maps this commercial product to it. The existing resale rule (`resaleAuthorised`) is then satisfied by existing code; this action decides nothing itself.
* **Licence key import** (`/admin/licences/import`, `licences:manage`): CSV (`product,license_key,region`) or TXT (one key per line +
  a product). *Preview* parses and classifies every row (ready / duplicate in file / already stocked / invalid, with line and reason)
  and stores nothing; *commit* re-runs the same checks against the database, then inserts the ready rows and the audit record in one
  transaction. If any row would be skipped the commit is refused unless the administrator confirms it (`acceptSkipped`). Products are
  matched by SKU, slug or unique name; reference products, region mismatches and products with no authorised supply source (a mapped, active supplier with a confirmed agreement, e.g. own stock) are invalid, and every imported key records its supplier and supplier product. Keys are encrypted (AES, `ENCRYPTION_KEY`)
  and fingerprinted (HMAC, unique) on arrival; responses and the audit record (`licence.import`: counts and product ids) never hold
  a key, and previews show only the last four characters. Without `ENCRYPTION_KEY` the import answers 503 and stores nothing.
* **Licence key detail and disable** (`/admin/licences/[id]`): shows safe metadata only (id, product, SKU, status, region, supplier and supplier SKU,
  stocked/changed times, how it was entered, reservation, order and assignment dates, and the audit history for anyone with `audit:read`). The
  encrypted key and its fingerprint are not selected by any admin query, and there is no admin way to view a key. **Disable** moves a key
  `available` -> `invalid` (the lifecycle's existing terminal state for a key that must not be sold; there is no separate "disabled" status),
  needs `licences:manage`, an explicit `confirm: true` and a 3-200 character reason, runs in one transaction that only updates the row if it is
  still in the state the rule checked, and writes `licence.disable` (`from`, `to`, `reason`, `variantId`; never the key) to the audit log.
  Fulfilment selects only `available` keys (or lapsed reservations), so a disabled key can never be reserved. A **reserved** key (an order is in
  progress) and an **assigned/delivered** key (already with a customer) are refused: the lifecycle table would allow `revoked`, but withdrawing
  a sold key needs a replacement/refund flow that does not exist yet, so it is not offered. `revoked` is therefore still set only by code.
* **Licences and orders/payments**: read-only apart from the import and the disable above. Keys are never selected (neither ciphertext nor fingerprint) and
  the list shows `••••••••`. There is no assign action and no way to reveal a key: assignment happens only inside the fulfilment
  transaction.

## Audit log

`AdminAuditLog` (migration `20261028000000_admin_audit`): `adminId`, `adminEmail` (copies, no foreign key), `action`,
`entityType`, `entityId`, `correlationId`, `metadata` (JSON), `createdAt`. A trigger refuses `UPDATE` and `DELETE`; the
admin application has no edit or delete path. It is written in the same transaction as the change; a failed change
leaves no record and a failed record rolls the change back. Metadata is the changed fields as `{ from, to }`,
passed through the logger's secret redaction (password, token, key, secret, authorization … by key name), clipped and
capped at 8 KB. Actions are listed in `server/admin/audit.ts`. **Deployment note**: the trigger does not stop `TRUNCATE`,
`DROP` or a superuser; the application's database role must not be granted `DELETE`, `TRUNCATE` or `ALTER` on that table.

Audited: publisher / category / subcategory create, update, delete · family update · product create, duplicate, promote, demote, update, status, availability · own stock setup · licence import · licence disable ·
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
* Admin sign-in is rate-limited per address (`adminLogin`) and per email (`account`), separately from customers (`docs/COMMERCE-SLICE.md`). MFA is not built yet.

## Intentionally not in this phase

Supplier credentials (none stored, none shown: "Supplier credentials are not configured"), supplier feeds / import, a payment
provider, tax rules, assigning licence keys, revealing a stored key, order or payment changes, editing images and their rights records, the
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

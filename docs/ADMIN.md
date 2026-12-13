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
| `/admin/licences/batches`, `/admin/licences/batches/[id]` (every key import: who, when, file, purchase reference, cost per key, where its keys are now) | `licences:read` |
| `/admin/licences/[id]` (one key's metadata, history, and the Disable action) | `licences:read` (disable `licences:manage`; history shown with `audit:read`) |
| `/admin/inventory` (stock levels per commercial product: available / reserved / sold / disabled / total; low = at or below the product's own threshold, default 10) | `licences:read` |
| `/admin/dashboard` (redirects to `/admin`) | `dashboard:read` |
| `/admin/products/new` | `catalogue:write` |
| `/admin/products/import` (bulk import from CSV or XLSX) | `catalogue:write` (price columns also need `pricing:write`) |
| `/admin/products/imports`, `/admin/products/imports/[id]` (import history; roll back) | `catalogue:read` (rollback `catalogue:delete`) |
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
| `POST /api/admin/product-imports` (`mode`: `inspect`, `preview` or `commit`; `format`: `csv` or `xlsx`; body up to 3.9 MB) | `catalogue:write` (+ `pricing:write` when the file sets prices) |
| `GET /api/admin/product-imports`, `GET /api/admin/product-imports/[id]` | `catalogue:read` |
| `POST /api/admin/product-imports/[id]/rollback` (body `{ confirm: true, reason }`) | `catalogue:delete` |
| `POST /api/admin/products/[id]/promote`, `.../demote` (body `{ confirm: <slug> }`) | `catalogue:approve` |
| `POST /api/admin/products/[id]/own-stock` (body `{ attestation: true }`) | `supplier:map` and `supplier:write` |
| `POST /api/admin/licences/import` (`mode`: `preview` or `commit`; `format`: `csv`, `txt` or `xlsx`; body up to 3.9 MB) | `licences:manage` |
| `GET /api/admin/licences/[id]` | `licences:read` |
| `GET /api/admin/licence-batches`, `GET /api/admin/licence-batches/[id]` | `licences:read` |
| `POST /api/admin/licences/[id]/disable` (body `{ confirm: true, reason }`) | `licences:manage` |
| `POST /api/admin/licence-batches/[id]/withdraw` (body `{ confirm: true, reason }`): every **available** key of the batch becomes `invalid`; reserved and sold keys are counted and left alone | `licences:manage` |
| `POST /api/admin/email-outbox/[id]/retry` (body `{ confirm: true, reason }`): one more attempt for a dead email; closes its `email_dead` exception | `orders:manage` |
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
| `GET /api/admin/provider-cases` (refunds and disputes at the provider that LicenseHub did not make; `docs/PAYMENTS-STRIPE.md`) | `payments:read` |
| `POST /api/admin/provider-cases/<id>/release` (resolve a case and end its refund hold; confirm + reason, audited) | `refunds:process` |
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
| `dashboard:read`, `catalogue:read`, `catalogue:write`, `pricing:read`, `supplier:read`, `orders:read`, `orders:manage`*, `orders:cancel`, `payments:read`, `customers:read`, `customers:manage`, `licences:read`, `licences:manage`* | ✔ | ✔ |
| `refunds:process` (refund a payment, retry a failed refund; see `docs/REFUNDS.md`), `catalogue:delete`, `catalogue:approve`, `pricing:write`, `supplier:write`, `supplier:map`, `settings:read`, `settings:manage`*, `admins:read`, `admins:manage`, `audit:read` | – | ✔ |

`orders:cancel` cancels an **unpaid** order (`POST /api/admin/orders/<id>/cancel`, confirm + reason, audited as `order.cancel`); a paid order or one with a payment in progress is refused.

* defined, used by the Phase 5 fulfilment / customer endpoints, and not used by any admin screen in this phase.

Rules that are enforced in the database transaction, not in the UI: nobody changes their own role or status; the last
active super administrator cannot be demoted or disabled; administrator changes are serialised (advisory lock) and the
acting administrator's authority is re-read inside the lock; a role or status change ends the target's sessions.

## Workflows

* **Create the first administrator**: `npm run admin:create -- --email … --name "…" --role admin|super_admin` (see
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
* **Bulk product import** (`/admin/products/import`, roadmap §7). **Formats**: CSV (UTF-8) or XLSX (first visible sheet; Excel, LibreOffice, Google Sheets), up to
  1,000 products and 2 MB per file; the first row names the columns. XLSX is read by `server/admin/xlsx.ts` (no dependency: a ZIP reader on `node:zlib` with a
  hard output cap, CRC checks, no entity or DTD processing; no zip64, encryption, macros or legacy .xls: each is refused with a message). **Steps**: *inspect* (headers,
  a suggested mapping that uses only exact normalised names or documented aliases, never a guess) → the administrator confirms the column mapping (ambiguous or duplicate
  headers and unmapped required fields block the next step; unmapped columns are listed as ignored and their contents are never read or stored) → *preview* (validates
  the whole file, stores nothing: counts, exact row errors, a sample of what will be created) → *commit* (re-validates against the database as it is now; if any row would be
  skipped it is refused unless the administrator acknowledges that). **Columns**: required `name`, `slug`, `publisher`, `category`; optional `subcategory`,
  `variant_label`, `sku`, `short_description`, `description`, `platforms`, `licence_type`, `term_months`, `region`, `selling_price`, `list_price`, `currency`,
  `tax_inclusive`, `image_url`, `image_alt` (a CSV template can be downloaded from the page). Publisher, category and subcategory are matched by slug or exact name and are
  never created. **Rows become the same thing "New product" makes**: a commercial draft in a family of its own, with unknown availability; prices (if given) are written as
  the price form writes them and need `pricing:write` for the whole file; an image URL is stored as an *unverified* reference that the storefront never renders. Validation reuses
  the single-product rules (slug format, lengths, regions, licence types, price rules). **Duplicates**: a repeated slug or SKU inside the file (first row wins), or a slug that
  is already a product's slug or former address, or a SKU already in use (any case), is reported and skipped; the unique indexes are the final guard, so a clash that appears
  while the import runs rolls everything back (409). **Transaction**: the import record, every family, product, price and audit entry are written in one transaction; any
  failure keeps nothing. **History**: `ProductImport` keeps who, when, file name, format, row/created/skipped counts, status and the column mapping; never the file or any
  cell. Each product links back through `importId`. **Rollback** (`catalogue:delete`, reason required): deletes the import's products and prices, but only while every one is still an
  untouched draft with no cart line, order line, licence key, supplier mapping or relation; otherwise nothing is deleted and the blockers are named. Audited as
  `product.import`, `product.create` and `price.set` per product, and `product.import.rollback`. Rejection reasons are shown at preview time and are not stored with the history.
* **Create / duplicate a product**: `/admin/products/new` makes a *draft commercial* product: the server fixes origin, status and
  availability, so it has no price, no SKU and is invisible to the storefront until priced, backed by an authorised supplier and
  approved. Duplicate copies descriptive content into a new draft in the same family (never SKU, prices, availability, stock,
  images, supplier links or flags). "Publish" = status `active`, "unpublish" = `inactive`, "archive" = `discontinued`: the row and its
  history are kept, and the storefront shows only commercial `active` products.
* **Promote reference → commercial** (`product.promote`): in place, on the same record (same id, slug, aliases, family, details), so there is no second listing. The slug must be typed back as confirmation. The product becomes a commercial *draft* with no price, stock or resale authorisation. **Demote** (`product.demote`) returns it to inactive reference information, only while no order line, licence key, cart line, supplier mapping or LicenseHub price depends on it. "Duplicate" remains a copy into a *new* product.
* **Own stock** (`stock.own`): one transaction that ensures the internal supplier `licensehub-own-stock` (type `internal`, active, agreement attested under the administrator's name) and maps this commercial product to it. The existing resale rule (`resaleAuthorised`) is then satisfied by existing code; this action decides nothing itself.
* **Licence key import** (`/admin/licences/import`, `licences:manage`): CSV or XLSX (`product,license_key,region`; the first visible sheet of an
  XLSX is read by the same dependency-free reader as the product import, up to 2 MB; sent as `contentBase64`) or TXT (one key per line +
  a product). The form offers a product picker (commercial products). A header that names the same column twice, a sheet error cell in the key column,
  a macro-enabled or legacy `.xls` workbook, a corrupt package, an empty file and more than 5,000 rows are refused as a whole (400); nothing is stored by a preview. *Preview* parses and classifies every row (ready / duplicate in file / already stocked / invalid, with line and reason)
  and stores nothing; *commit* re-runs the same checks against the database, then inserts the ready rows and the audit record in one
  transaction. If any row would be skipped the commit is refused unless the administrator confirms it (`acceptSkipped`). Products are
  matched by SKU, slug or unique name; reference products, region mismatches and products with no authorised supply source (a mapped, active supplier with a confirmed agreement, e.g. own stock) are invalid, and every imported key records its supplier and supplier product. Keys are encrypted (AES, `ENCRYPTION_KEY`)
  and fingerprinted (HMAC, unique) on arrival; responses and the audit record (`licence.import`: counts, product ids and the provenance below) never hold
  a key, and previews show only the last four characters. Without `ENCRYPTION_KEY` the import answers 503 and stores nothing.
* **Import batches (provenance)**: every committed import creates one `LicenceBatch` in the same transaction as its keys and the audit record:
  who imported it (copied, no foreign key), when, the source file name, the file's row counts (`rowsTotal`, `rowsDuplicate` = in-file + already-stocked + lost to a concurrent import, `rowsInvalid`; `keyCount` = imported; null on batches recorded before they existed), the supplier's **purchase reference** and the **cost per key with its currency** (given
  together or not at all, whole non-negative cents; the cost is copied onto each key). Every key stores its `batchId`. `/admin/licences/batches` lists the
  imports; a batch page shows the provenance, the keys' current status counts and the products/suppliers involved, and links to the filtered key list
  (`/admin/licences?batch=<id>`). A preview records nothing; a refused commit, or one where another import stocked every key first (409), leaves no batch.
  Keys stocked before batches existed have no batch and are shown as such. A batch never holds a key, ciphertext or fingerprint, and cannot be edited. The audit
  record is `licence.import` on entity `LicenceBatch`. Verified with a 1,000-key import (preview, commit, re-import refused, concurrent double import).
* **Withdrawing a bad batch** (batch page, "Withdraw unsold keys", `licences:manage`): for a supplier recall or leaked/wrong keys. In one transaction the
  batch's available keys are locked and moved to `invalid` (the same rule as disabling one key); keys reserved for an order in progress and keys already
  with customers are counted and **not touched** (run it again once those orders settle; sold keys go through licence reports, replacement or refunds).
  One `licence.batch.withdraw` audit row records the counts per product and the reason, never a key. Stock figures follow at once. Repeating it
  withdraws nothing more. Tested against a concurrent checkout (`adminLicences.integration.ts`).
* **Supplier-confirmed expiry (rule D-10)**: a key can carry the moment its licence term ends, **as the supplier confirmed it**. Nothing is estimated or
  extended automatically: the date comes only from a person, with the supplier's confirmation reference. Two ways to record it:
  (1) in the key import, two optional CSV/XLSX columns `expires` (aliases `expiry`, `expires_at`, `expiry_date`) and `expiry_ref` (alias `expiry_reference`):
  `expires` must be a full ISO 8601 timestamp **with a zone**, e.g. `2027-03-01T00:00:00Z` or `2027-03-01T02:00:00+02:00`, read as that exact UTC instant; a bare
  date is refused (it does not say when the licence ends, and guessing would show the customer a wrong date). A row that gives an expiry needs a reference: its
  own `expiry_ref`, or else the batch's *Purchase reference*; an expiry already in the past is refused (such a key could never be sold). A bad row is skipped
  with its reason, like any other bad row. (2) On the key's page (`/admin/licences/[id]`, "Record expiry" / "Correct expiry", `licences:manage`, any key status):
  the timestamp, the supplier's reference and a reason; leaving the timestamp empty removes the recorded expiry. Every change is audited
  (`licence.expiry.set` / `licence.expiry.clear`, with before and after, never a key). **Effects:** a key whose expiry has passed (the expiry instant itself
  counts as expired) is never counted as available stock, never reserved or sold, and is never assigned if its term ended while it was held for an order
  (that order's fulfilment fails visibly for a person to act on); the key page shows "expired". A customer sees "Valid until <date> UTC" or "Expired <date> UTC"
  next to a licence **only when a date was recorded**; no date is ever invented. Keys stocked without one behave exactly as before. A key a customer already
  holds is never revoked or hidden because its date passed. Database: `LicenceInventory.expiresAt` / `expiryRef` (both set or both empty, enforced by a check
  constraint); migration `20261202000000_licence_expiry` is additive.
  **Reveal rule (decided 17 Nov 2026).** The *first* reveal of a key whose recorded expiry has passed is **blocked**: the customer would be given a key that no
  longer activates. The reveal answers 409 `licence_expired`, no key is returned, the attempt is logged (`LicenceAccessLog.action = reveal_blocked_expired`), and the
  account page shows "This licence key has expired and cannot be shown" with a button, "Contact support about this expired key", that opens a licence-key report
  (the one case where a never-shown key can be reported). A key the customer was **already shown** stays viewable after its expiry, as often as they ask.
  Support then has three audited, permissioned ways out: **replace** it (Admin > Support > the report, `licences:manage`; the administrator must **choose the replacement key themselves** (manual fulfilment: the system never picks one;
  the request carries `replacementInventoryId`, the key must be in-stock, unexpired and of the same product, and `assignedBy` records who chose it, so an expired or unsuitable choice is refused), **withdraw** it and refund the order (refunds need `refunds:process`), or **correct the date**
  when the supplier confirms it was wrong (the key page, "Correct expiry", `licences:manage`, supplier reference required): the customer can then reveal it.
  There is no way to reveal an expired key without a recorded, attributed, audited administrator action. Migration `20261203000000_expiry_controls`.
  **Expiring-stock alerts.** The `alertOperators` job (every 15 minutes) flags **unsold** keys (available, or a lapsed hold) whose *recorded* expiry falls within the
  warning period or has already passed. The period is **Admin > Settings > "Warn about expiring stock"** (`expiryWarningDays`, whole days 1 to 365, default 30). It never
  calculates or guesses a date: keys with no recorded expiry are ignored. Each key is announced **once per (warning period, recorded expiry date)** (table
  `LicenceExpiryAlert`): repeated runs add nothing, while a corrected date or a changed warning period is a new period and announces again. One exception per product
  appears on Admin > Exceptions (`licence_expiring`; *critical* when no other unsold key remains sellable beyond the period, otherwise *warning*) and one digest email goes
  to `OPS_ALERT_EMAIL` with product, SKU, counts, earliest recorded expiry (UTC) and remaining stock; it never contains a key, ciphertext, fingerprint or customer detail.
  The announcement is stored in the same transaction as the email and exception, so a failure leaves nothing marked announced and the next run retries. With no
  operations mailbox configured the exceptions are still raised.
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

Audited: publisher / category / subcategory create, update, delete · family update · product create, duplicate, promote, demote, update, status, availability · own stock setup · licence import · licence disable · licence expiry set and clear · bulk product import and its rollback ·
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
* Admin sign-in is rate-limited per address (`adminLogin`) and per email (`adminAccount`), separately from customers (`docs/COMMERCE-SLICE.md`); second-factor, reset and own-account actions have their own limiters. Two-step verification is described above.

## Intentionally not in this phase

Supplier credentials (none stored, none shown: "Supplier credentials are not configured"), supplier feeds / import, a payment
provider, tax rules, assigning licence keys, revealing a stored key, order or payment changes, editing images and their rights records, the
catalogue content fields the schema does not have (included, requirements, activation notes, architecture), product
aliases editing, bulk edit / export, MFA, admin creation from the UI.

## Administrator lifecycle

Added after the final audit (docs/final-audit, "Missing Work Completeness Check"). Implemented in `auth/adminAccount.ts`, `auth/mfa.ts`, `repositories/adminLifecycle.ts` and `services/adminAccountHandlers.ts`; tested in `services/adminLifecycle.integration.ts` and `auth/adminAccount.test.ts`.

| Capability | How it works |
|---|---|
| **First administrator** | Still `npm run admin:create` (an operator with database access). Everyone after that is invited. |
| **Invite** | Admin users page (super administrator, `admins:manage`). The inviter chooses the role; it is never defaulted. Token: 256 random bits, stored as SHA-256, single use, valid 3 days. Re-inviting an address replaces the earlier link; a pending invitation can be withdrawn. The invitee sets their own password at `/admin/accept-invite#token=...` and is **not** signed in by it. |
| **Delivery of the link** | By email through the `EmailSender` boundary. **No email provider exists yet**, so today the server reports `delivery: "manual"` and shows the link once to the inviter, to hand over by a channel they trust. Nothing is described as emailed unless it was. |
| **Change password** | My account (`/admin/account`). Needs the current password. Ends every session and issues a fresh one to this browser. Audited. |
| **Forgot password** | `/admin/forgot-password`. Always the same answer; a link is produced only for an active administrator. 30-minute single-use token, stored hashed. A reset ends every session and does **not** switch two-step verification off. **Needs the email provider to reach anyone.** |
| **Two-step verification** | TOTP (RFC 6238, the `otpauth` library) with an authenticator app, a QR code, and 10 single-use recovery codes (80 bits each, stored hashed). The secret is AES-GCM encrypted under a key derived (HKDF) from `ENCRYPTION_KEY`, so `ENCRYPTION_KEY` must be set before anyone can enrol. A TOTP code works once (the accepted time-step is stored). |
| **Sign-in with two-step** | The password step returns a one-time challenge (5 minutes, 5 guesses) and **no session**. `POST /api/admin/auth/mfa` with a code or recovery code creates the session. |
| **Mandatory?** | **In production (`NODE_ENV=production`) it is always required: `ADMIN_MFA_REQUIRED=false` is ignored** (the app logs `config.admin_mfa_override_ignored` once, `deploy:check-env` fails it, and `loadConfig().adminMfaOverrideIgnored` is true). Outside production `ADMIN_MFA_REQUIRED=true` turns it on and unset or `false` leaves it optional, so development, tests and the browser suites need no authenticator. When required, an administrator who has not enrolled gets 403 `mfa_required` from every admin API except the account and enrolment ones, and the console redirects them to `/admin/account`. |
| **Lost authenticator** | With recovery codes: sign in with one, then make a new set. Without: another super administrator uses **Reset two-step** on the Admin users page (reason required, audited, ends their sessions). If the only super administrator is locked out: `npm run admin:reset-mfa -- --email <address>` on a machine with database access. |
| **Sessions** | My account lists your live sessions (browser and OS label, signed in, last active, expiry; never a token), ends one, or ends all the others. |

Rate limits (each its own budget; override with `RATE_LIMITS`): `adminLogin` 20 per 15 min per address and `adminAccount` 10 per 15 min per **email** (so a rotated `X-Forwarded-For` cannot brute-force one account); `adminMfa` 10 per 15 min per address and per administrator; `adminReset` 5 per hour per address and per email (reset requests, invitation acceptance); `adminSecurity` 15 per hour per session (password, two-step and session actions).

Audit actions: `admin.password.change`, `admin.password.reset`, `admin.mfa.enable`, `admin.mfa.disable`, `admin.mfa.reset`, `admin.mfa.recovery_used`, `admin.mfa.recovery_regenerate`, `admin.invite`, `admin.invite.revoke`, `admin.invite.accept`, `admin.session.revoke`, and the sign-in events `admin.login` (with `method`: `password`, `totp` or `recovery`), `admin.login.failed` (with `reason`: `wrong_password`, `account_disabled`, `second_factor_invalid`, `second_factor_unavailable`) and `admin.logout`. None carries a password, token, code or secret.

**Sign-in events** (`repositories/adminLifecycle.ts`): a successful sign-in is written in the same transaction as its session (no record, no session). With two-step on, the password step is not a sign-in; the event is written when the code is accepted. A refused sign-in is recorded only for an administrator that exists (an unknown address has nobody to attribute it to and is only logged, without the address); it stores the reason and a coarse client label ("Chrome on Windows"), never what was typed, and at most one row per administrator and reason per 5 minutes so a guessing run cannot flood an append-only table (the rate limiters already stop the guessing, and every failure is still logged). The failure record is best effort: it never changes the answer, which stays identical for every refusal. Sign-out records `admin.logout` only when a live administrator session was actually ended. Not recorded: a request refused by the rate limiter before it reaches sign-in, and client IP addresses (kept out of the immutable table on purpose).

## Running and testing

```
npm run typecheck && npm run lint && npm run build
npm run catalogue:test      # includes src/server/admin/admin.test.ts (rules, parsers, permission matrix, source-tree rules)
npm run test:integration    # includes src/server/admin/admin.integration.ts and repositories/adminUpgrade.integration.ts
```

The integration tests run the real handlers against throw-away PostgreSQL instances with real session cookies:
401 / 403 on every endpoint, per-role permission enforcement, CSRF, ID substitution and smuggled fields, audit
records and their atomicity, append-only history, secret hygiene, query-count stability and the Phase 5 → 6 upgrade.

## Restocking and stock levels (Part 1)

* **Counts are derived, never stored**: `/admin/inventory` counts `LicenceInventory` rows by status (available; reserved; sold = assigned or
  delivered; disabled = revoked or invalid; total). There is no counter column to drift, so import, reservation, fulfilment, cancellation
  (reservation release), failed payment and disablement are each reflected the moment the key row changes. Proven in
  `licenceRestock.integration.ts` ("follow a key through reservation, fulfilment, release and disablement").
* **Low-stock threshold**: `ProductVariant.lowStockThreshold` (nullable; null = default 10). Edited with the other product fields
  (`PATCH /api/admin/products/[id]`, `catalogue:write`, audited as `product.update`), shown on `/admin/inventory` and used by the
  filter and the dashboard alerts. A product is *low* when 1 <= available <= threshold, *out of stock* at 0. No notifications are sent.
* **Rollback of an import** is deliberately not offered: a batch is immutable provenance. A key that must not be sold is disabled one
  by one (`available` -> `invalid`); reserved and sold keys cannot be disabled, so no flow can pull a key from an order.

**Answering the common questions.** How many keys: `/admin/inventory` (available / reserved / sold / disabled / total per product).
Which are low: the same page, Level column and filter, and the dashboard alerts. When and by whom were keys imported: `/admin/licences/batches`.
Which order consumed a key and what happened to it: `/admin/licences/[id]` (Order, and "Order history": reserved, sold, delivered, released).
Why an import failed: the preview lists every problem row with its line and reason; a refused commit stores nothing and leaves no batch.

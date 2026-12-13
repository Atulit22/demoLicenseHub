# Persistence

How the commerce domain is stored in PostgreSQL, and the rules that keep it correct. Commerce stays
**disabled** (`COMMERCE_ENABLED` off): this layer is real and tested, but no customer can place an order.
See [COMMERCE-ARCHITECTURE.md](COMMERCE-ARCHITECTURE.md) for the model and
[DATABASE.md](DATABASE.md) for running the database.

## Layers and boundaries

```
API route file          src/app/api/**/route.ts       picks a handler; no Prisma, no SQL
  ↓ gates               src/server/commerce/http.ts   shape → Origin → auth → validation → commerce switch
  ↓ handler             src/server/services/handlers.ts   maps outcomes to responses
  ↓ domain rules        src/server/commerce/*.ts      pure functions, no I/O (cart, order, payment, licence, tax, status)
  ↓ repository          src/server/repositories/*.ts  loads rows, applies one domain rule, writes the result
  ↓ Prisma client       src/server/db/prisma.ts       one client per process, `inTransaction`
  ↓ PostgreSQL          prisma/migrations             constraints, unique indexes, row locks
```

`src/server/architecture.test.ts` enforces it: route files contain no Prisma, only repositories (and the
seed, client wrapper and test infrastructure) import the Prisma client, browser code never imports
`@/server` or the client, and no database setting is a `NEXT_PUBLIC_*` variable.

| Repository | Owns | Notes |
| --- | --- | --- |
| `products.ts` | commercial view of a variant | one query for variant + publisher + category + prices + supplier mappings, one grouped query for licence stock. Never takes a price, SKU, currency or availability from a caller. |
| `carts.ts` | `Cart`, `CartItem` | owner-scoped (customer id or token hash); every mutation locks the cart row. |
| `orders.ts` | `Order`, `OrderItem`, `OrderStatusEvent` | creation in one transaction; owner-scoped reads; state changes under an order lock. |
| `payments.ts` | `Payment`, `PaymentWebhookEvent` | idempotent start; idempotent, verified-event processing. |
| `licences.ts` | `LicenceInventory`, `LicenceAssignment` | reservation with `FOR UPDATE SKIP LOCKED`; all-or-nothing manual fulfilment with a staff-chosen key per line. |
| `suppliers.ts` | `Supplier`, `SupplierProduct`, `SupplierCost`, `SupplierAvailability` | administrator operations; no public route. |
| `adminAudit.ts`, `adminCatalogue.ts`, `adminSupply.ts`, `adminCommerce.ts` | `AdminAuditLog` and the admin screens' reads and writes | bounded, paged reads; every write is one transaction with its audit record. See `docs/ADMIN.md`. |
| `customers.ts` | `Customer`, `Address` | no credentials written; owner-scoped addresses; order snapshots. |
| `catalogueSeed.ts` | reference catalogue rows | idempotent; never touches commercial fields. |

A repository function takes either the Prisma client or a transaction handle (`Db`), so functions compose
into one transaction without knowing about each other.

## Transaction strategy

Default isolation (read committed) plus **explicit row locks** taken at the start of each aggregate
operation. Locks are taken in a fixed order (cart or order first, then rows reached from it) so
concurrent operations cannot deadlock; a deadlock or write conflict (`P2034`) is retried up to 3 times.
A plain read is never wrapped in a transaction.

| Operation | Transaction contents |
| --- | --- |
| Add / change / remove cart line | lock cart → load cart and variant → domain rule → upsert/delete lines → extend expiry |
| Create order | lock cart → re-check idempotency key → load variants → domain `createOrder` → insert order + items + first status event → mark cart `converted` |
| Start payment | lock order → domain `beginPayment` → insert payment → update order state + status event |
| Provider event | lock order → record event id → domain `applyProviderEvent` → update payment + order + status event → mark event processed |
| Fulfil order (staff only; never triggered by payment) | lock order → require an explicit key choice for every line → lock each chosen key `FOR UPDATE` and validate it → assign (staff id recorded in `LicenceAssignment.assignedBy`) → order and fulfilment to `fulfilled` + events + licence email queued |
| Order status change | lock order → domain `transitionOrder` → update + event |

Everything inside one transaction commits or rolls back together; tests inject a failing trigger into
the database to prove it for order creation, payment events and fulfilment.

## Idempotency

| Operation | Key | Guarantee |
| --- | --- | --- |
| Create order | `Idempotency-Key` header; unique `(customerId, idempotencyKey)` | the same key returns the same order (200 instead of 201); parallel identical requests create one. |
| Start payment | `Idempotency-Key` header, stored as `<orderId>:<key>` in the unique `Payment.idempotencyKey` | same key → same payment; no second open payment is possible; one customer's key cannot collide with another's. |
| Provider event | `(provider, eventId)` unique in `PaymentWebhookEvent` | first delivery processed, repeats ignored; 8 simultaneous deliveries apply once. A delivery rejected for a mismatch is remembered as rejected and rejected again on replay. An event for an unknown payment is not recorded, so the provider's retry can succeed. |
| Licence assignment | `LicenceAssignment.inventoryId` unique; `fulfilOrder` is a no-op on a fulfilled order | a key is assigned at most once, whatever the code does. A payment event can never assign one: only the staff approval does. |
| Stocking a key | unique keyed fingerprint | the same key cannot be stocked twice, whitespace and unicode variants included. |

## Price snapshots and history

- A cart line stores the unit price, currency and basis **as the database said when it was added**
  (`CartItem.unitPriceCents`, `priceSnapshotAt`). `checkStoredCart` compares it with the current price;
  a difference is reported (`price_changed`) and `createOrder` refuses to proceed until the customer
  re-confirms. The cart is never silently re-priced and the old price is never silently charged.
- An order copies product name, SKU, variant label, publisher, licence terms (`productSnapshot`), unit price,
  tax rate, tax, totals and both addresses. `OrderItem.variantId` is `ON DELETE SET NULL`: deleting a product
  keeps the order intact. Tests change name, price, SKU, status and platforms, and delete the product, then
  prove the order is byte-for-byte the same.
- Supplier cost is a history (`SupplierCost`), so margin on a past order can be reconstructed.

## Who can do what (authorization boundary)

| Caller | Allowed |
| --- | --- |
| anyone | browse the catalogue (does not touch these tables), `GET /api/catalogue/lookup` |
| holder of a cart token / customer | their own cart only |
| customer | their own orders and payments; creating an order and starting a payment |
| administrator | create customers, fulfil orders by explicitly selecting the key(s) (`licences:manage`) (and, later, the admin surface below) |
| provider | webhook, proven by signature |

Authentication does **not exist yet**, so `authenticate()` returns nobody: customer and administrator
routes answer `401`. Reads are owner-scoped in the query itself (`WHERE id = ? AND customerId = ?`), so even
with authentication a wrong id returns `404` and never reveals that another customer's record exists.
Supplier, product, price, stock, licence and order-management operations exist only as repository
functions; no public endpoint calls them. **Future admin boundary:** an authenticated administrator role
(`auth: "admin"` in `route()`), separate from customer sessions, with every write recorded in an audit log
and no admin route reachable without it. Built in phase 6: see `docs/ADMIN.md`.

## Error handling

`errors.ts` maps every thrown error to a stable `{ error: { code } }`: `400` invalid request, `401`
unauthenticated, `403` forbidden / wrong origin, `404` not found (including "not yours"), `409` conflict
(duplicate, invalid transition, price changed, insufficient stock), `422` domain refusal (not orderable,
tax unavailable, payment mismatch), `503` commerce disabled / payments not configured, `500` anything
else. A 500 body is always the same generic message. The server log line contains the error name, the
Prisma/driver code and the first line of the message with URLs and `key=`/`password=` fragments removed;
never SQL parameters, stack traces, licence keys or secrets. Log fields named like secrets are redacted
at any depth (`logger.ts`).

## Database constraints (defence in depth)

TypeScript validates first; the database refuses what code must never write, even if code is wrong:
typed enums for every status; non-negative money; a selling price needs a basis and can never be a
publisher price; `total = subtotal − discount + tax`; positive quantities; unique SKU, slug, order number,
payment provider reference, payment idempotency key, webhook event, licence fingerprint and licence
assignment; one open cart per customer; a reserved licence always names its order item and expiry; foreign
keys everywhere. `catalogue.integration.ts` tests these directly, and a drift test proves the migrated
database equals `schema.prisma`.

## Indexes

Reviewed against the repositories' access paths: every lookup key (variant `catalogueProductId`, slug, SKU,
family, publisher, category; supplier `(supplierId, supplierSku)` and `variantId`; customer email; order
number, `(customerId, idempotencyKey)`, `(customerId, createdAt)`; payment `(provider, providerPaymentId)`
and idempotency key; webhook `(provider, eventId)`; licence fingerprint, `(variantId, status)`,
`reservedForOrderItemId`; cart token hash, `(status, expiresAt)`) has an index or unique constraint, and a
test lists them. Added in this phase, each for a concrete path: `Order(customerId, idempotencyKey)`
(replay), `LicenceInventory(reservedForOrderItemId)` (assignment lookup), `Cart(status, expiresAt)` (expiry
sweep). Queries are bounded (`take`, ≤ 50 per page, ≤ 200 variants per batch), use `select`, and a test
asserts that loading 12 variants issues exactly two queries.

## Deliberately not built

Customer authentication and registration, password reset, a live payment provider, payment UI, production
VAT configuration, email, licence delivery to customers, refund initiation, invoices, the admin UI and its
authentication, an audit log, rate limiting, and real supplier sync. They are tracked in
[PRODUCTION-COMMERCE-CHECKLIST.md](PRODUCTION-COMMERCE-CHECKLIST.md).

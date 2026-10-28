# Commerce architecture

Status: **persistence is real, commerce is off.** The domain rules are connected to PostgreSQL through
repositories and the API routes, and all of it is tested against a real database. Nothing accepts an order,
takes a payment or delivers a licence: `COMMERCE_ENABLED` is off, the storefront still shows every product as
"Not yet available to order", and the 54 reference products cannot be ordered.
Read this with [PERSISTENCE.md](PERSISTENCE.md) (repositories, transactions, idempotency),
[PRODUCTION-COMMERCE-CHECKLIST.md](PRODUCTION-COMMERCE-CHECKLIST.md) (the gate before real orders) and
[DATABASE.md](DATABASE.md) (running the database).

## Request flow

```
API route -> validation / security -> domain services -> repositories -> Prisma -> PostgreSQL
 (picks a     (shape, Origin, auth,     (pure rules in      (load, apply one   (one client,  (constraints,
  handler)     strict body, switch)      src/server/commerce) rule, write)       transactions) locks, indexes)
```

## The flow

```
catalogue ─▶ product variant ─▶ cart ─▶ order ─▶ payment ─▶ fulfilment ─▶ delivery
 (content)    (what is sold)    (intent)  (record)  (money)   (licence)     (customer)
```

| Stage | Where | What it owns |
| --- | --- | --- |
| Catalogue | `src/lib/catalogue`, `data/catalogue/approved` | Storefront content: names, descriptions, URLs, families. Read-only to commerce. Unchanged by this phase. |
| Product / variant | `ProductFamily`, `ProductVariant`, `VariantPrice` tables; `src/server/commerce/variant.ts` | The independently purchasable item, its lifecycle status, origin, availability, prices. |
| Cart | `Cart`, `CartItem`; `cart.ts` | One currency, one line per variant, a **price snapshot** per line. |
| Order | `Order`, `OrderItem`, `OrderStatusEvent`; `order.ts` | An immutable record of what was sold, at what price and tax, to whom. |
| Payment | `Payment`, `PaymentWebhookEvent`; `payment.ts` | Provider-neutral payment state. No card data. |
| Fulfilment | `LicenceInventory`, `LicenceAssignment`; `licence.ts` | Encrypted licence keys, reservation, assignment, delivery. |
| Suppliers | `Supplier`, `SupplierProduct`, `SupplierCost`, `SupplierAvailability`; `supplier.ts` | Where stock and cost come from; whether resale is authorised. |

Business rules are **pure TypeScript functions over plain data** (`src/server/commerce/*.ts`): no database,
no framework, fully unit-tested. Repositories (`src/server/repositories/*.ts`) load rows, apply one rule and
write the result inside a transaction. The domain was not rewritten to add persistence; the repositories
reuse it.

## Reference catalogue vs commercial catalogue

| | Reference catalogue (today) | Commercial catalogue (future) |
| --- | --- | --- |
| Source | Publisher information, original wording | LicenseHub's authorised supplier data |
| `origin` | `reference` | `commercial` |
| `status` | `inactive` | `draft` → `pending_review` → `active` |
| Prices | none | LicenseHub selling price (`priceBasis = licensehub`) |
| SKU, stock, cost | none | supplier SKU, stock or licence inventory, supplier cost |
| Orderable | never | only when every rule in `orderability()` holds |

The seed (`npm run db:seed`) writes the 54 reference products as `reference / inactive / unknown`, with no
price rows, no stock, no SKUs, no suppliers and no licence keys. Promoting a record to commercial is a
reviewed step that this phase deliberately does not take. The seed never overwrites commercial fields of
a row that already exists.

### Product lifecycle

`draft → pending_review → active → inactive → discontinued`. Only `active` can be sold; `inactive`
(reference or paused), `draft`, `pending_review` and `discontinued` cannot. Internal status is never
shown to customers; the storefront shows availability wording only.

### One rule for "can this be ordered" (`orderability`)

All of these must hold, or the variant is refused with the first failing reason:
commerce enabled · status `active` · origin `commercial` · resale authorised by an active supplier with a
confirmed agreement · a LicenseHub selling price · price basis `licensehub` · availability `in_stock` or
`low_stock` · stock not zero. The browser's "add to basket" check (`canPurchase` / `toBasketProduct`) is a convenience for the UI only:
it cannot see status, origin or supplier agreements, so the server re-checks everything and is authoritative.

## Pricing

Three different things, never mixed:

| Field | Meaning | Where | Used for |
| --- | --- | --- | --- |
| `referencePriceCents` | the publisher's published list price | `VariantPrice` | information only, never charged |
| `sellingPriceCents` (+ `priceBasis = licensehub`) | what LicenseHub charges | `VariantPrice` | the only price an order may use |
| supplier cost | what LicenseHub pays | `SupplierCost` (history) | margin |

- Margin is **computed** (`margin()`), never stored, and is `null` unless a selling price and a cost are
  both known, in the same currency, with a tax-exclusive selling price. No margin is calculated today.
- Money is integer cents plus a currency code. An unknown price is `NULL`, never `0`.
- A database CHECK forbids a publisher price in the selling-price slot, and requires a basis whenever a
  selling price exists.

### Cart price snapshot and order history

- Adding to a cart prices the line from the **server's** variant record (`addItem` has no price
  parameter) and stores the snapshot. Before checkout, `checkCart` compares snapshot and current price; a
  difference blocks the order until the customer confirms.
- `createOrder` re-prices from the current server record, then **copies** product name, SKU, variant label,
  publisher, licence terms, prices, tax rate and both addresses onto the order. It never reads the product
  again, and `OrderItem.variantId` is `SET NULL` if a product is deleted. A test mutates and discards the
  source product and proves the order is unchanged.

## Order state machine

```
pending → payment_pending → paid → processing → fulfilled → completed
   │            │             └──────────┴─────────┴────────→ refunded / partially_refunded
   └→ cancelled └→ failed / cancelled          (processing → failed)
```

`cancelled`, `refunded` and `failed` are final; money that was taken leaves only through a refund state.
`paid`/`processing` additionally require a paid payment, `fulfilled`/`completed` fulfilled licences.
Payment, fulfilment and licence each have their own small machine (`status.ts`). Every change is recorded
as an `OrderStatusEvent`. The Prisma enums mirror the TypeScript lists and a test fails if they drift.

## Payments

`PaymentProvider` (`createCheckout`, `retrievePayment`, `refundPayment`, `verifyWebhook`) is the only
coupling point. Orders and payments know a provider by a plain key and the provider's own payment id.
**No provider is implemented**; `getPaymentProvider` returns one that refuses every call, so nothing can
silently succeed. `beginPayment` takes the amount from the order total (no amount parameter) and is
idempotent on its key; `applyProviderEvent` applies each provider event once, rejects amount/currency
mismatches, and ignores out-of-order events. Card data never enters the system: card entry happens on the
provider's hosted page, and a test pins the payment record's fields.

## Tax / VAT

No rate is built in (the old 19% default is removed). `calculateTax` needs rules from `TAX_RULES_JSON`
(country × tax class → basis points) and otherwise returns `unconfigured`; unknown country, unknown tax
class and missing rule are separate non-guessing results. Orders cannot be created without a determined
tax (`tax_unavailable`). Inclusive and exclusive pricing are supported. This is a mechanism, not a claim
of tax compliance; what LicenseHub must supply is in the checklist.

## Licence fulfilment

`LicenceInventory` holds one encrypted key per row (AES-256-GCM, `ENCRYPTION_KEY`) with a keyed HMAC
fingerprint (`UNIQUE`, so a key cannot be stocked twice). `reserveLicences` is all-or-nothing across an
order; reservations expire; `assignLicences` binds reserved keys to an order item; `LicenceAssignment.inventoryId`
is `UNIQUE`, so a key can never be assigned twice even by buggy code. Shortage is an error, never a
generated key. **The inventory is empty** and nothing generates keys.

## Suppliers

`Supplier` (publisher / distributor / supplier / internal, with `agreementConfirmed`), `SupplierProduct`
(the supplier's SKU, mapped or not to a variant), `SupplierCost` and `SupplierAvailability` histories.
Future flow: supplier data → mapping → validation (existing importer rules) → approved catalogue →
LicenseHub product → storefront. A variant is resale-authorised only through a mapped product of an
active supplier with a confirmed agreement; with no suppliers, nothing is.

## API boundaries (`src/app/api`)

| Route | Needs | Today |
| --- | --- | --- |
| `GET /api/catalogue/lookup` | public | works (existing; card data only) |
| `GET/POST/DELETE /api/cart`, `POST /api/cart/items`, `PATCH/DELETE /api/cart/items/[productId]`, `GET /api/cart/check` | cart token or customer | repository-backed; `503 commerce_disabled` while the switch is off |
| `POST /api/customers` | administrator, `customers:manage` | `401` anonymous, `403` customer; public registration is `POST /api/auth/register` (not commerce, see `docs/AUTHENTICATION.md`) |
| `GET/POST /api/orders`, `GET /api/orders/[id]`, `POST /api/payments`, `GET /api/payments/[id]` | customer | repository-backed; authenticated by session cookie (`401` anonymous), then `503 commerce_disabled` while the switch is off |
| `POST /api/payments/webhook/[provider]` | provider signature | `503 payments_not_configured` (no provider) |
| `POST /api/fulfilment` | administrator, `licences:manage` | `401` anonymous, `403` customer or role without the permission |

With the switch on (only inside the isolated integration tests) the same handlers run the full flow: cart,
check, order, payment, verified webhook, fulfilment.

Every route runs the same gates in order (`http.ts`): request shape → Origin → authentication → authorization →
strict validation → commerce switch (skipped by account routes, which are not commerce) → operation (repository-backed; errors mapped to stable codes, no leaks). Bodies never
carry price, total, tax, currency or status: sending one is a `400` naming the field. Internal table
shapes are never returned; routes will map to view types.

## Admin surface (built in phase 6: `docs/ADMIN.md`)

Future admin work maps onto the existing tables: **products** (status, review, promotion to commercial),
**prices** (`VariantPrice`), **stock** (`stockQuantity`, inventory counts), **suppliers** (agreements,
SKU mapping, cost history), **orders** (status events, refunds), **customers**, **licence inventory**
(stock keys, revoke/invalidate). Administrator authentication and permission checks exist (phase 5: `auth: "admin"` plus `permission:` on a route, see `docs/AUTHENTICATION.md`); the interface and the append-only `AdminAuditLog` now exist (`docs/ADMIN.md`).

## Database technology

PostgreSQL with Prisma ORM **7.10.1** (stable). Prisma 8 is only a release candidate (8.0.0-rc.x) at the
time of writing, so it was not used for a commerce foundation; the 7 → 8 upgrade is a documented, separate
step. PostgreSQL is a managed-cloud default (strong constraints, partial unique indexes, JSON, transactions).
The `pg` driver adapter keeps the client portable to serverless runtimes. SQLite is not used.

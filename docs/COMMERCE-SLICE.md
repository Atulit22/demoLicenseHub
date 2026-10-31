# Commerce vertical slice (backend)

One product can go from a reference record to a delivered licence, entirely in the backend and proven by
`src/server/services/commerceSlice.integration.ts` (real PostgreSQL, real route handlers, fake keys, fake payment provider).

```
promote (admin) -> own stock (admin) -> price -> import keys -> activate
customer: cart -> order  [keys RESERVED here, 15 min]
       -> POST /api/payments            (fake provider: provider payment id + fake checkout URL)
       -> signed webhook payment.paid   (verified, ledgered, amount/currency matched)
       -> order paid -> fulfilled AUTOMATICALLY (reserved keys assigned; no admin call)
       -> GET  /api/orders/<id>/licences                      (never a key)
       -> POST /api/orders/<id>/licences/<assignmentId>/reveal (the only place a key is returned)
```

## What changed in the existing flow

* **Reserve at order creation.** `createOrderFromCart` reserves the keys of key-sold products inside the order transaction
  (`repositories/reservations.ts`, the unchanged `FOR UPDATE SKIP LOCKED` code, moved so orders and fulfilment can share it).
  A shortage rolls the whole order back (`insufficient_stock`, HTTP 409) and the cart stays open. Products with no key
  inventory (tracked stock / supplier feed) hold nothing here, as before.
* **Release.** `persistOrderChange` returns the held keys to the pool whenever an order becomes `failed` or `cancelled`.
  A hold that simply lapses is pickable by the next buyer after the expiry sweep (`releaseExpiredReservations`), exactly as before.
* **Fulfilment reuses the hold.** `fulfilOrder` keeps keys still held by the order item (refreshing a lapsed hold if nobody
  took the key) and reserves only what is missing; a shortage fails the fulfilment and leaves the order paid with
  `fulfilmentStatus = failed` for an administrator to retry through `POST /api/fulfilment`.
* **Webhook -> fulfilment.** `processEventAndFulfil` calls the unchanged `processProviderEvent`, then fulfils on a verified paid
  event (also on a duplicate delivery, so a crash between the two steps heals on the provider's retry).

## Fake payment provider

`commerce/providers/fake.ts`, behind the existing `PaymentProvider` interface. HMAC-SHA256 over the raw body
(`x-fake-signature`), constant-time comparison, deterministic event ids `evt_fake_<payment>_<type>`, idempotent
`createCheckout`, deterministic refund ids. `commerce/providers/index.ts` resolves it only when `PAYMENT_PROVIDER=fake`, a webhook
secret is set and `NODE_ENV` is not `production`; a provider registered with `registerPaymentProvider` always wins.

## Customer licence access

`repositories/customerLicences.ts`. List: owner-only, no key material. Reveal: owner-only, authenticated, rate-limited
(`reveal`), writes `LicenceAccessLog` *before* decrypting, marks the licence delivered through `markDelivered` the first time,
`Cache-Control: no-store`. Anything that is not the caller's own licence is the same 404 as one that does not exist, and the refusal is
logged as `reveal_denied`. Both endpoints stay available when ordering is closed, so a customer keeps access to what they bought.

## Rate limiting

`server/rateLimit.ts`: fixed windows in `RateLimitBucket`, keyed by a SHA-256 of limiter name + identity. Declared on a route with
`rateLimit: { name, by: "address" | "session" }` and counted just before the operation runs. Limits: `login` (customer and admin
sign-in), `register`, `password` (forgot and reset), `payment`, `reveal`. Override with `RATE_LIMITS` (see `.env.example`).
The client address comes from `X-Forwarded-For` / `X-Real-IP`, which are only trustworthy behind a proxy that sets them.

## Database

Migration `20261031000000_commerce_slice`: `LicenceAccessLog`, `RateLimitBucket` (additive; rollback SQL in its header).

## Fulfilment hardening (Part 2)

What already existed and was kept unchanged: reserve at order creation with `FOR UPDATE SKIP LOCKED`; `LicenceAssignment.inventoryId`
UNIQUE; one transaction per fulfilment under the order row lock (`lockOrder`), which makes a repeat or concurrent fulfilment of the same
order return `already: true` instead of assigning again; paid webhook -> automatic fulfilment; administrator retry at `POST /api/fulfilment`;
release on `failed` / `cancelled`; owner-only licence list and reveal. There is still **no** real payment provider (only the fake one) and
this phase adds none.

* **Fulfilment trail** (`FulfilmentEvent`, migration `20261104000000_fulfilment_events`, append-only by trigger): `licence_reserved`,
  `licence_assigned` (an assigned key *is* sold: there is no separate sold event), `licence_delivered`, `reservation_released`,
  `order_fulfilled`, `fulfilment_failed`. Written in the same transaction as the change, with counts and key row ids only, so a rolled-back
  fulfilment leaves no event. It is the order-level counterpart of `OrderStatusEvent` (status only) and `AdminAuditLog` (administrators only).
* **Per-key delivery**: revealing one key of a multi-unit line marks only that key `delivered` (`markLicenceDelivered`); previously the first
  reveal marked every unit of the line delivered. `markDelivered` (whole line) remains for callers that mean it.
* **Customer UI**: `/account/orders` lists the customer's orders; "View licences" loads that order's licences, "Show licence key" calls the
  reveal endpoint, with Copy and Hide. The key lives only in component state. All access control is server-side.
* `releaseReservation` and `releaseExpiredReservations` now run in a transaction and record their release events.

## Hardening audit (Part 3)

**Impossible states are refused by the database**, not only by the code (migration `20261105000000_inventory_integrity`, added `NOT VALID`
so it could not fail on older data; `20261106000000_lifecycle_integrity` then validates them, and fails, changing nothing, if an existing row breaks a rule):
an available key carries no reservation, and a sold (assigned or delivered) key always names its order line. Already enforced: a reserved key
names its order line and expiry; one assignment per key (`inventoryId` UNIQUE); one key fingerprint per key; assignments cannot be deleted
out from under an order line (`RESTRICT`). `src/server/testing/invariants.ts` asks the database ten further questions (sold key without an
assignment, fulfilled line whose licence count is not its quantity, licence for the wrong product, ...) and the lifecycle tests run it after
every step.

**Counting.** `total = available + reserved + sold + disabled` always holds, because every figure is counted from the key rows. A hold whose
time has run out is counted as *available* on the admin screens (the next buyer can take it), and nothing needs a scheduler for that;
`releaseExpiredReservations` exists but is not called by anything, so a lapsed hold simply stays reserved in the table until someone takes it.

**Refunds.** A `refunded`, `cancelled` or `failed` order lists and reveals no licence (404). A *partial* refund keeps access, because the
system does not record which units were refunded. A key that was already shown cannot be un-shown, and a sold key is never put back in stock.

**What is not built (deliberately):** a payment provider (only the fake one exists, refused in production), a storefront checkout that calls
the order and payment APIs (the checkout page is a summary), a refund flow that revokes or replaces keys, and a scheduler for expiring
pending orders. Until those exist the system is a verified back end, not a live shop.

## Pre-checkout verification

**One clock.** Every stock figure and every reserve decision compares `reservedUntil` (stored as a UTC instant) against the application's
`now`, passed as a `Date`. The database zone never enters into it. The one exception is the storefront catalogue query, which has no injected
clock and reads `now() AT TIME ZONE 'UTC'`; the two agree because both are the real time in the same zone-free instant.

**One idea of "sellable".** A key is sellable when it is `available`, or `reserved` with a hold that has run out. The reserve rule, the cart and
order orderability check (`keyStockFor`), the storefront "orderable" filter, the admin inventory, the dashboard and the low-stock alerts all use it.
Before, only the reserve rule did, so an abandoned order on the last key hid the product from sale for good (nothing sweeps lapsed holds).

**Late payment.** If a hold lapses, another buyer takes the key and the first buyer then pays, the money is recorded, the order stays paid with
fulfilment `failed`, the other buyer keeps the key, and an administrator retries after a restock (`POST /api/fulfilment`). Starting a payment does
not yet check that the hold is still live; closing that gap belongs with checkout (see below).

**Closed shop, open library.** With ordering closed (for example tax rules missing, which fails closed), a customer can still list their orders, open
them, list their licences and reveal them. Creating carts, orders and payments stays closed.

**Database rules** (migration `20261106000000_lifecycle_integrity`): a sold key must have an assignment; a key with an assignment can never become
available or reserved again; an assignment must be for the same product as the key and for the line the key is held for. The CHECK constraints from
`20261105000000` are validated.

**Deferred, on purpose:** refunds that revoke or replace keys, and unit-level partial refunds (a partial refund keeps access because the system does not
record which units were refunded); a real payment provider; expiring abandoned pending orders; extending or re-checking the hold when a payment starts.

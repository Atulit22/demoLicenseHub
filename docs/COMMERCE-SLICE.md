# Commerce vertical slice (backend)

One product can go from a reference record to a licence delivered by staff, entirely in the backend and proven by
`src/server/services/commerceSlice.integration.ts` (real PostgreSQL, real route handlers, fake keys, fake payment provider).

```
promote (admin) -> own stock (admin) -> price -> import keys -> activate
customer: cart -> order  [keys RESERVED here, 15 min]
       -> POST /api/payments            (fake provider: provider payment id + fake checkout URL)
       -> signed webhook payment.paid   (verified, ledgered, amount/currency matched)
       -> order paid, AWAITING STAFF REVIEW (no key assigned, no licence email; the held keys are only a stock hold)
       -> staff (licences:manage) pick the key(s) per line: POST /api/fulfilment {orderId, keys}  [the ONLY place a key is assigned]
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
* **Fulfilment is manual, always.** There is no setting for it: `FULFILMENT_MODE` no longer exists and any value fails config loading and
  `deploy:check-env`. `fulfilOrder` is called only by the admin approval endpoint `POST /api/fulfilment`. It requires `keys`, a choice
  naming **every** order line with **exactly** its quantity of inventory ids; anything else (no choice, a missing or extra line, a wrong
  count, a duplicate, a key of another product, an assigned/revoked key, another buyer's hold, a key past its supplier-confirmed expiry) returns
  `422 invalid_choice` and changes nothing. A key held for the order at checkout is **not** used implicitly: it is assigned only if staff
  select it, and held keys that were not selected go back to stock. Each chosen key is locked `FOR UPDATE` and validated in the
  transaction, and `LicenceAssignment.inventoryId` is UNIQUE, so two staff members approving at once cannot assign a key twice. A shortage
  fails the fulfilment and leaves the order paid with `fulfilmentStatus = failed` for staff to retry after restocking.
* **Webhook -> settlement only.** `settleProviderEvent` calls `processProviderEvent` and, for a verified paid event (also on a duplicate delivery),
  returns `fulfilment: "awaiting_review"`. It does not import or call `fulfilOrder`, assigns nothing and sends no licence email; the paid
  order's held keys stay held for `REVIEW_HOLD_MS` (30 days) while it waits for staff.

## Customer email stages (manual fulfilment)

Three separate messages, each its own `EmailOutbox` row with its own status (`pending`, `sending`, `sent`, `dead`), attempt count, timestamps, automatic
retry with backoff and (for `dead`) an audited admin retry (`POST /api/admin/email-outbox/<id>/retry`). No second email system exists.

| Stage | Template | Triggered by | Dedupe key |
| --- | --- | --- | --- |
| Payment receipt | `payment_received` | automatically, inside the payment transaction (`holdForReview`); says the team will review the order | `payment-received:<orderId>` |
| Welcome email | `welcome` | **staff**: `POST /api/admin/orders/<id>/welcome-email` (`orders:manage`, confirm + reason, audited as `order.welcome_email`) | `welcome:<orderId>` |
| Licence ready | `licence_ready` | `fulfilOrder`, inside the transaction in which staff select the key(s) and approve | `licence-ready:<orderId>` |

The welcome email is **not a gate**: staff may approve a key without sending it, and sending it assigns and delivers nothing. A second request for the
same order queues nothing (`already: true`), so a double click or a second staff member cannot welcome the customer twice; a welcome that died is sent
again with the outbox retry, never as a second message. Only paid orders (`paid`, `processing`, `fulfilled`) can be welcomed. The per-order status of the
three stages is `getOrderEmailStages` (`repositories/orderEmails.ts`), shown on Admin > Orders > order as "Customer emails"; it never exposes the
recipient, the body or the provider's error text. Proven in `repositories/orderEmails.integration.ts` and `mail/welcomeEmail.test.ts`.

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
`rateLimit` (one rule or a list; `by: "address" | "session" | "input"`) and counted just before the operation runs; the first
exceeded rule answers 429 with `Retry-After`. Override any default with `RATE_LIMITS` (see `.env.example`).

| Limiter | Default | Keyed by | Routes |
|---|---|---|---|
| `login` | 20 / 15 min | client address | `POST /api/auth/login` |
| `account` | 10 / 15 min | email (customer sign-in and password reset are kept apart: the key is prefixed `customer:` or `reset:`) | `POST /api/auth/login` (with `login`), `POST /api/auth/forgot-password` (with `password`) |
| `register` | 10 / hour | client address | `POST /api/auth/register` |
| `password` | 10 / hour | client address | `POST /api/auth/forgot-password`, `POST /api/auth/reset-password` |
| `verifyEmail` | 20 / hour | client address | `POST /api/auth/verify-email` |
| `resendVerification` | 5 / hour | customer (account) | `POST /api/auth/resend-verification` |
| `resendVerificationAddress` | 20 / hour | client address | `POST /api/auth/resend-verification` (checked after the account rule) |
| `passwordChange` | 10 / hour | customer (account) | `POST /api/customer/password` (wrong-password guesses count) |
| `cartCreate` | 100 / 10 min | client address | `POST /api/cart`, **only when it creates a new anonymous cart** (a caller who already owns a cart, or is signed in, is not counted). It adds a row for a caller who is nobody, so it is bounded: audit S10/A4 |
| `payment` | 20 / 10 min | customer | `POST /api/payments` |
| `reveal` | 30 / 10 min | customer | `POST /api/orders/<id>/licences/<assignmentId>/reveal` |
| `orderCancel` | 10 / 10 min | customer | `POST /api/orders/<id>/cancel` |
| `orderCreate` | 10 / 10 min | customer | `POST /api/orders` (counted first; a retried request counts too) |
| `orderCreateAddress` | 60 / 10 min | client address | `POST /api/orders` (counted after the customer's own rule; looser because many customers can share an address) |
| `coupon` | 60 / 10 min | customer | `POST /api/cart/quote`, **and** `POST /api/orders` when the request sends a discount code (one budget for both, so trying codes through either spends the same allowance) |
| `adminLogin` | 20 / 15 min | client address | `POST /api/admin/auth/login` |
| `adminAccount` | 10 / 15 min | email | `POST /api/admin/auth/login` (with `adminLogin`). Administrator accounts have their own budget: customer traffic cannot lock them out |
| `adminMfa` | 10 / 15 min | client address (sign-in step only) **and** administrator | `POST /api/admin/auth/mfa` (address, plus the administrator once the challenge is claimed); `POST /api/admin/me/mfa/enable`, `/mfa/disable`, `/mfa/recovery-codes` (administrator) |
| `adminReset` | 5 / hour | client address; forgot-password also by email | `POST /api/admin/auth/forgot-password` (address and email), `POST /api/admin/auth/reset-password` and `POST /api/admin/auth/accept-invite` (address) |
| `adminSecurity` | 15 / hour | administrator (session) | `POST /api/admin/me/password`, `DELETE /api/admin/me/sessions/<id>`, `POST /api/admin/me/sessions/revoke-others`, `POST /api/admin/me/mfa/setup`, `/mfa/enable`, `/mfa/disable`, `/mfa/recovery-codes` |
| `adminRefund` | 30 / 10 min | administrator (session) | `POST /api/admin/payments/<id>/refunds` |

"Customer" and "administrator" mean the signed-in account (its id, not its cookie), so extra sessions do not multiply the allowance. Every
default above is the value in `DEFAULT_LIMITS` (`src/server/rateLimit.ts`) and every route is the one that declares the rule; a test that
fails if this table and the code disagree does not exist yet, so re-check both when changing either.

Client address: the `X-Forwarded-For` entry `TRUSTED_PROXY_HOPS` places from the right (default 1), so entries the client wrote
are ignored; `X-Real-IP` only when there is no `X-Forwarded-For`. Set `TRUSTED_PROXY_HOPS` to the number of proxies in front of
the app (see "Operating the limiters" below). Not covered: back-off beyond fixed windows. The `account` limiter lets someone who knows an
email lock its sign-in for one window, never longer.

### Operating the limiters (verify-email, resend-verification, password change)

* **Isolated buckets.** `verifyEmail` and `passwordChange` have their own counters, so a burst of password-reset requests from one address
  cannot lock people out of verifying their email, or the reverse. Each limiter is overridden on its own in `RATE_LIMITS`, e.g.
  `RATE_LIMITS={"resendVerification":{"limit":3,"windowSec":3600}}`; an invalid entry affects only that limiter (its default applies) and
  limiting can never be switched off.
* **Shared by every instance.** Counters are rows in PostgreSQL updated with one atomic upsert, so any number of app instances share one
  budget and concurrent requests cannot both take the last slot (tested with parallel requests across separate handler instances).
  Nothing is kept in process memory.
* **What a customer sees.** `429` with `Retry-After` (whole seconds until the current window ends) and the same generic body for every
  limiter: no message depends on whether an account, token or address exists. A refused request sends no email and changes nothing.
  `resend-verification` answers a uniform `202` otherwise, and `verify-email` counts valid and invalid tokens alike.
* **Order of rules.** `resend-verification` checks the account first and the address second. Once an account is refused, its further
  requests stop there and do not spend the shared per-address budget, so one abusive account cannot use up the allowance of other
  customers behind the same address. A request refused by the address rule has already used one of its account's five.
* **Anonymous requests** to `resend-verification` get `401` before any counter is touched.
* **Fixed windows.** A caller can use up to twice the limit across a window boundary (the end of one window and the start of the next).
  Counters of windows older than two days are deleted opportunistically.
* **Tuning.** If support hears "too many attempts" from a real customer, raise that limiter in `RATE_LIMITS` (no deploy of code needed, only
  a restart with the new environment); the response's `Retry-After` tells you how long the customer must wait.

### `TRUSTED_PROXY_HOPS` is a deployment requirement

Every per-address limiter identifies the caller from `X-Forwarded-For`. The value is only correct if `TRUSTED_PROXY_HOPS` equals the
number of proxies between the internet and the app that **append** to that header (default 1; a CDN in front of a load balancer is 2).

| Misconfiguration | Effect |
|---|---|
| Set too low (e.g. 1 behind a CDN + load balancer) | The "client" is an intermediate proxy, shared by many customers: they exhaust each other's per-address budgets and lock one another out. |
| Set too high | An entry the client wrote is used as the address: a caller can pick a fresh bucket by forging the header and the per-address limits stop working. |
| No proxy sets `X-Forwarded-For` or `X-Real-IP` | Every caller falls into one shared `unknown` bucket (fail closed): customers lock each other out. |

Per-account limits (`resendVerification`, `passwordChange`, sign-in `account`) do not depend on the address and still hold. Before launch,
and again whenever a CDN, WAF or load balancer is added or removed, verify the value behind the real proxy chain (see
`PRODUCTION-COMMERCE-CHECKLIST.md`). The hosting and CDN choice is still open, so this value cannot be fixed yet.

## Database

Migration `20261031000000_commerce_slice`: `LicenceAccessLog`, `RateLimitBucket` (additive; rollback SQL in its header).

## Fulfilment hardening (Part 2)

What already existed and was kept unchanged: reserve at order creation with `FOR UPDATE SKIP LOCKED`; `LicenceAssignment.inventoryId`
UNIQUE; one transaction per fulfilment under the order row lock (`lockOrder`), which makes a repeat or concurrent fulfilment of the same
order return `already: true` instead of assigning again; administrator approval with an explicit key choice at `POST /api/fulfilment` (a paid webhook no longer fulfils);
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
fulfilment `failed` once staff try to approve it, the other buyer keeps the key, and staff retry with a freshly chosen key after a restock (`POST /api/fulfilment`). Starting a payment now
checks that the hold is still live (see "Payment start" below), so a payment can no longer START on a lapsed hold; this path remains only for a customer who
starts paying and then takes longer than the payment window (default 30 minutes) to complete.

**Closed shop, open library.** With ordering closed (for example tax rules missing, which fails closed), a customer can still list their orders, open
them, list their licences and reveal them. Creating carts, orders and payments stays closed.

**Database rules** (migration `20261106000000_lifecycle_integrity`): a sold key must have an assignment; a key with an assignment can never become
available or reserved again; an assignment must be for the same product as the key and for the line the key is held for. The CHECK constraints from
`20261105000000` are validated.

**Deferred, on purpose:** refunds that revoke or replace keys, and unit-level partial refunds (a partial refund keeps access because the system does not
record which units were refunded); a real payment provider; expiring abandoned pending orders.

## Payment start: reservation re-check and hold extension

`POST /api/payments` (`startPayment` in `repositories/payments.ts`) is where an order with reserved licences becomes an order with a payment. The
reservation is handled at three points, and nowhere else:

| When | What happens | Where |
| --- | --- | --- |
| Order creation | Keys of key-sold products are reserved for 15 minutes (`RESERVATION_TTL_MS`), in the order's transaction. | `createOrderFromCart` |
| **Payment start** | The reservation is **re-validated and extended** (below), in the same transaction that records the payment. | `startPayment`, `lockAndCheckHold`, `extendHold` |
| Verified paid event | The order becomes `paid` and waits for staff; held keys stay held (`REVIEW_HOLD_MS`). **Nothing is assigned or sent.** | `settleProviderEvent`, `holdForReview` |
| Staff approval | Staff select the key(s) per line; they are locked, validated and assigned, with staff id and time recorded. | `POST /api/fulfilment`, `fulfilOrder` |

**The invariant.** Under the order's row lock, and before any payment row exists, the server checks all of:

* the order is `pending`, `unpaid` and `unfulfilled` (cancelled, failed, paid, fulfilled and refunded orders are refused: `order_not_payable`);
* the stored amounts agree with each other: each line is quantity x its stored unit price, and the order totals are the sums of the lines
  (`orderTotalsConsistent`; `order_totals_mismatch`). It uses the order's own snapshot, so a catalogue price change after the order cannot fail it,
  and no client value is read: the request body is `{ orderId }` and nothing else;
* every line still links to a product that is still sellable (active, commercial, resale authorised, priced; `item_unavailable`). Stock is
  deliberately not asked of the catalogue here: the order's own keys are reserved, so the catalogue correctly shows them as taken;
* every line holds **exactly** its quantity of keys that are `reserved`, belong to the line's own product, are held for this order's line, and whose hold
  has not run out (`reservedUntil > now`). A missing, expired, reassigned, wrong-product, already-sold or surplus key refuses the payment
  (`reservation_unavailable`). A product with no key inventory holds nothing, so it cannot be paid for (fulfilment could never deliver it).

**Locking.** The check reads the keys with `SELECT ... FOR UPDATE` (in id order) inside the transaction that holds the order lock, and keeps those row
locks until commit. Meanwhile `releaseExpiredReservations` now selects with `FOR UPDATE SKIP LOCKED`, so it skips keys a payment start is deciding on and
never releases them, and `reserveInTransaction` already skipped locked rows, so no other buyer can take them. If the sweep or another buyer got there
first, the rows have already changed and the check sees a missing key, never a stale success. Two payment starts for one order serialise on the order
lock: the second finds the first's payment (same key: returned unchanged; different key: `payment_conflict`). A webhook or fulfilment on the same order
takes the same lock.

**Extension (decision: revalidate, then extend once, for a fixed window).** A hold that is still valid is lengthened to `now + window` and never
shortened. The window is `PAYMENT_HOLD_MINUTES` (whole minutes, 30 to 120, default 30; an invalid value keeps commerce off and, in production, is logged as `config.commerce_invalid`). It is longer than the
15 minute order hold because it has to cover the customer's time on the provider's page. The extension is written in the same transaction as the
payment row and the order's move to `payment_pending`, so the three commit or roll back together. It cannot be repeated: a repeat of the same request
returns the existing payment without re-checking or extending, an order can hold only one open or settled payment, and a failed payment fails the order
(final) and releases its keys. An expired hold is **never** revived: the customer must check out again. No fulfilment event is written for the extension
(the order's status event records the payment start).

**When it cannot start.** A refusal writes nothing: no payment, no order change, no key change. The API answers `409` with
`{ error: { code, message } }`, for example `reservation_unavailable`: "The licence reserved for this order is no longer available. Please start a new
checkout to reserve it again." The reason (`missing`, `expired`, ...) and the order id go to the server log only; the response carries no key, id,
fingerprint, ciphertext or SQL. The refused order stays `pending`; its lapsed keys go back to the pool when someone else reserves them or a sweep runs.
If a payment already exists (an earlier request with the same key), it is returned as it is and nothing is hidden or rolled back; if the hold has since
lapsed, the provider's confirmation is handled by the late-payment path above.

**Who decides what.** The browser can only ask to start a payment for its own order. It cannot send an amount, price, status, key or hold length (unknown
body fields are rejected with 400). An order becomes `paid` only from a signature-verified provider event through `settleProviderEvent`, and fulfilment
runs only from the admin-only `POST /api/fulfilment` with an explicit key choice, never as a consequence of payment. Proven in `services/paymentStart.integration.ts`.

**Not covered.** A hold is not extended again for a customer who is still on the provider's page when the window ends (keep the provider's checkout
session no longer than `PAYMENT_HOLD_MINUTES`); there is no database trigger that forbids inserting a payment for an unreserved order (the application
path is the only writer); abandoned `pending` orders are still not expired.

# Checkout

How a customer goes from basket to a paid order, and where each rule lives. The server owns every figure; the browser only sends what
the customer typed and shows what the server answered.

## The basket

`BasketProvider` (src/components/basket) has two modes, chosen by `GET /api/commerce/status`:

| Ordering | Basket | Notes |
|---|---|---|
| closed | browser-local list of product ids (as before) | No Add buttons anywhere; product pages say "Not available to order"; header basket hidden. |
| open | the **server cart** (`/api/cart`) | Prices are the server's. A visitor holds a cart token (localStorage `licensehub-cart-token-v1`); a signed-in customer's cart follows the account, so it survives a change of device. A basket saved in the browser before ordering opened is moved into the server cart once. |

Sign-in and registration send the token (`x-cart-token`); the server merges the anonymous cart into the account's cart.
A price that moved is **not** silently re-priced: the customer must press "Update my basket to the current prices"
(`POST /api/cart/refresh`, empty body) before they can place the order.

## The checkout page (`/checkout`)

1. Not signed in: a sign-in / register gate (the basket comes along).
2. Billing details (prefilled from the saved default billing address) and **country**: the choices are exactly the countries the tax
   rules cover (`TAX_RULES_JSON`), published as `countries` by `/api/commerce/status`. There is no other list of "where we sell".
3. **Tax preview**: `POST /api/cart/quote { countryCode }` computes subtotal, tax and total exactly as order creation does, writing
   nothing and reserving nothing. The order recomputes; the order's figures are what is charged.
4. Consent (below), then **Place order and pay**.
5. `POST /api/orders` (billing address + consent, `Idempotency-Key`) then `POST /api/payments { orderId }` (`<key>-pay`), then the
   browser follows `redirectUrl`. One key per visit, a synchronous re-entry guard and a disabled button mean a double click creates one
   order and one payment (also enforced by the server's idempotency).

Each refusal has its own message: `price_changed`, `not_orderable` (with a specific one for sold out), `insufficient_stock`,
`tax_unavailable`, `payments_not_configured`, `payment_provider_error`, and the payment-start refusals (`reservation_unavailable` ...).

## Fulfilment is always manual: payment never selects or delivers a licence

There is no automatic mode and no setting for one. `FULFILMENT_MODE` no longer exists: any value for it keeps commerce closed (config problem) and fails
`deploy:check-env`, so nobody can believe automatic delivery is switched on.

A confirmed payment (Stripe or PayPal, by webhook, capture, or the stale-payment and reconciliation jobs) **only records the money**: the order becomes `paid`
with fulfilment `unfulfilled`, an invoice is numbered, and the customer gets a "payment received" email (never a key). The key reserved at checkout is only
a **stock hold**, not a selection: it stops overselling and is kept for 30 days (`REVIEW_HOLD_MS`) so the expiry sweep cannot give it to another buyer. **No key
is selected or assigned and no "licence ready" email is sent until a person approves the order.**

Approval is `POST /api/fulfilment` with `{ orderId, keys: { <orderItemId>: [<inventoryId>, ...] } }` (Admin > Orders > the order > "Approve and deliver licences",
which lists the selectable keys per line; permission `licences:manage`). The selection is **mandatory and explicit**: every line needs exactly its quantity of
keys. A request without it, with an empty or short list, or with an unsuitable key (wrong product, expired, sold, held for another order, duplicated) is
refused whole (`invalid_choice`, 422) and changes nothing. The chosen keys are locked (`FOR UPDATE`) and validated in the same transaction that assigns them;
unchosen held keys go back to stock. The staff member (`LicenceAssignment.assignedBy`), the keys and the time (`assignedAt`) are recorded, and the action is
audited as `order.fulfil`. Approving twice, or two people at once, assigns exactly once, and one key can never be assigned to two orders. The "licence ready"
email is sent only then (`dedupeKey licence-ready:<orderId>`). The payment receipt, the staff-sent welcome email and the licence-ready email are separate tracked
rows ([COMMERCE-SLICE.md](COMMERCE-SLICE.md)).

Refunding a paid order that was never approved returns its held keys to stock. After a hold lapses (30 days unreviewed) the key may be sold to someone else;
staff can then only select another available key, or restock first.

## Returning from the payment page

| Address | Meaning |
|---|---|
| `/checkout/return?order=<id>` | The page polls `GET /api/orders/<id>` every 2 s for up to 2 minutes. Paid + fulfilled: "Your licence is ready". Paid, not yet fulfilled (in manual mode, until staff approve): "Payment received", and we email when the licence is ready. Paid but fulfilment failed: "licence delayed". Failed/cancelled: "didn't go through" + **Try again**. Nothing after 2 minutes: "still waiting, we'll email you". |
| `/checkout?cancelled=<id>` | The customer left the payment page. `POST /api/orders/<id>/restore-basket` puts the items back (not doubling lines already there) and cancels the order if no payment was started. A payment that is already in flight is left to settle or expire, and its items still come back **unless a payment holds the last key** (the product is then out of stock until the hold ends). |

## Consent (A4) and the legal text

An order can only be placed with `consent: { termsVersion, withdrawalVersion }` equal to the CURRENT versions in `src/lib/legal.ts`
(`parseConsent`). They are stored on the order with the server's timestamps and the customer's address **as an HMAC** under a key derived
from `ENCRYPTION_KEY` (never in clear). The admin order page shows them; orders from before this existed show "not recorded".

> **TODO(legal, J2): everything in `src/lib/legal.ts` is a placeholder.** The Terms of Sale, the withdrawal / digital-content notice and
> their wording must be supplied by the business and its legal adviser. When they exist: put the text on `/terms` etc., change it in
> `legal.ts`, and bump the version strings (customers then agree again, and each order records which version it was placed under).

## First-order discount codes

A code marked "First order only" is governed by these rules (`commerce/coupon.ts` `checkCouponUsable`, `repositories/coupons.ts`):

1. A customer who has **a paid order** (paid, partially refunded or refunded) is not eligible.
2. **At most one live order per customer holds a first-order code, whichever first-order code it is.** A second eligible code does not start a second allowance. Ordinary (not first-order) codes and orders without a code are not affected, and an unpaid first-order order does not stop the customer ordering anything else.
3. The allowance is released when that order is **cancelled, expires or fails** (it is no longer "live", the same rule that returns a use of a limited code). The refusal text when it is still held: "You already have an order waiting for payment that uses a first-order discount. Pay for it or cancel it first."
4. An **idempotent retry** of the same order (same `Idempotency-Key`) returns that order before any eligibility check: it consumes nothing.
5. **Concurrency:** order creation takes the customer's cart row, then a customer-scoped advisory lock (`lockCustomerForCoupon`), then the coupon row, in that order only, and counts live first-order orders afterwards, so concurrent requests for one customer, with the same code or different ones, run one after the other. (Two orders from one customer already queue on the cart row because only one cart can be open; the customer lock keeps the rule true without relying on that.)

**Policy decision still open for the owner.** A discount is granted when the order is *placed*. If a customer places a discounted order, then pays a *different* order first, the discounted order stays payable at its discounted total (they now have a paid order, so they cannot place another first-order order, but the one already granted is not withdrawn). A stricter alternative is to re-check eligibility when the payment starts; that can surprise a customer who followed the checkout correctly, so it is not done.

**Editing a code never changes an order already placed.** Two things guarantee it:

- *Settings are read under the lock.* After the order transaction has locked the coupon row it **reads the coupon again** and decides on those values (active flag, percentage or amount, minimum, scope, window, limits, first-order flag). An administrator's edit that was still in flight has committed by then and applies; a coupon deleted in the meantime is "not found" (a clean refusal, not an error), as is one whose code no longer matches. Admin edits and deletes lock the same row first (`updateCoupon`, `deleteCoupon`), so the lock order stays: cart row, then customer lock, then coupon row; admin code takes the coupon row only.
- *The classification is a snapshot.* Each redemption stores `firstOrderSnapshot`, the coupon's "First order only" flag **at the moment the discount was granted**. A live order that was granted a first-order discount keeps holding the allowance if an administrator later turns the flag off; turning it on later does not reclassify earlier ordinary uses of the code.

**Existing redemptions (migration `20261116000000_coupon_redemption_first_order_snapshot`).** The column is nullable and the migration changes no data. For redemptions recorded before it existed the flag at the time was never stored, so it **cannot be proven from the database and is not guessed**: those rows are `NULL` and are classified by the coupon's *current* flag, exactly as before, which means the old edit-the-flag loophole still applies to *those rows only* (they are live only while their order is unpaid and unexpired). Rollout: (1) apply the migration, then deploy (or deploy first: an older version just writes `NULL`); (2) check `SELECT count(*) FROM "CouponRedemption" r JOIN "Order" o ON o.id = r."orderId" WHERE r."firstOrderSnapshot" IS NULL AND o.status NOT IN ('failed','cancelled')`. If it is 0 (the expected case for a shop that has not launched, since discount codes have not been live) nothing is ambiguous. If not, the rows drain as those orders are paid, cancelled or expire; an administrator should not edit "First order only" on a code that still has such orders. A backfill is possible only from the append-only audit log (the code's `coupon.create` record and later `coupon.update` changes, with times), and only for codes whose history there is complete; it was deliberately not done automatically, and any backfill needs the owner's approval of that evidence.

Order creation is also protected against abuse (`POST /api/orders`): rate limits `orderCreate` (per customer) and `orderCreateAddress` (per address, looser), the same per-customer `coupon` budget as the quote whenever a code is sent, and a **single generic message** for any refused code (the quote still explains why; the order endpoint must not tell a guesser which codes exist). A limited request answers 429 with `Retry-After` before anything is read or written: no key reserved, no use counted, no order created. These limits need `TRUSTED_PROXY_HOPS` to match the real proxy chain, or customers share (too low) or choose (too high) their address bucket.

**Residual stock-holding risk that rate limiting does not solve.** An order reserves its keys for 15 minutes (`RESERVATION_TTL_MS`; 30 to 120 minutes once a payment starts, `PAYMENT_HOLD_MINUTES`). Within the limits a verified customer can still hold up to 10 orders x up to 99 units per line for 15 minutes at a time, and several accounts multiply it. The fraud caps (`FRAUD_FIRST_ORDER_CAP_CENTS`, `FRAUD_DAILY_SPEND_CAP_CENTS`) bound the *value* of orders but are **off unless configured**, and no cap on the number of unpaid orders or units held per customer exists. Owner decision: set the fraud caps for launch, and consider a cap on live unpaid orders or held units per customer (it would block ordinary customers in the abusive case only, which is why it was not added unasked).

## Development: the fake payment page

With `PAYMENT_PROVIDER=fake` the "hosted payment page" is `/dev/fake-checkout` (pay, decline, or cancel). It reports the outcome to
`POST /api/dev/fake-payment`, which feeds the same processing a signed webhook uses. Both answer **404** in production and with any other
provider. `npm run db:fixtures` sets this up; `npm run e2e:checkout` walks the whole journey (see e2e/README.md).

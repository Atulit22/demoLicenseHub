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

## Returning from the payment page

| Address | Meaning |
|---|---|
| `/checkout/return?order=<id>` | The page polls `GET /api/orders/<id>` every 2 s for up to 2 minutes. Paid + fulfilled: "Your licence is ready". Paid: "preparing". Paid but fulfilment failed: "licence delayed". Failed/cancelled: "didn't go through" + **Try again**. Nothing after 2 minutes: "still waiting, we'll email you". |
| `/checkout?cancelled=<id>` | The customer left the payment page. `POST /api/orders/<id>/restore-basket` puts the items back (not doubling lines already there) and cancels the order if no payment was started. A payment that is already in flight is left to settle or expire, and its items still come back **unless a payment holds the last key** (the product is then out of stock until the hold ends). |

## Consent (A4) and the legal text

An order can only be placed with `consent: { termsVersion, withdrawalVersion }` equal to the CURRENT versions in `src/lib/legal.ts`
(`parseConsent`). They are stored on the order with the server's timestamps and the customer's address **as an HMAC** under a key derived
from `ENCRYPTION_KEY` (never in clear). The admin order page shows them; orders from before this existed show "not recorded".

> **TODO(legal, J2): everything in `src/lib/legal.ts` is a placeholder.** The Terms of Sale, the withdrawal / digital-content notice and
> their wording must be supplied by the business and its legal adviser. When they exist: put the text on `/terms` etc., change it in
> `legal.ts`, and bump the version strings (customers then agree again, and each order records which version it was placed under).

## Development: the fake payment page

With `PAYMENT_PROVIDER=fake` the "hosted payment page" is `/dev/fake-checkout` (pay, decline, or cancel). It reports the outcome to
`POST /api/dev/fake-payment`, which feeds the same processing a signed webhook uses. Both answer **404** in production and with any other
provider. `npm run db:fixtures` sets this up; `npm run e2e:checkout` walks the whole journey (see e2e/README.md).

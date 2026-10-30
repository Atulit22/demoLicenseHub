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

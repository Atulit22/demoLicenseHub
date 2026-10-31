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
`rateLimit` (one rule or a list; `by: "address" | "session" | "input"`) and counted just before the operation runs; the first
exceeded rule answers 429 with `Retry-After`. Override any default with `RATE_LIMITS` (see `.env.example`).

| Limiter | Default | Key | Routes |
|---|---|---|---|
| `login` | 20 / 15 min | address | `POST /api/auth/login` |
| `adminLogin` | 10 / 15 min | address | `POST /api/admin/auth/login` |
| `account` | 10 / 15 min | email (customer, admin and reset kept apart) | customer sign-in, admin sign-in, forgot-password |
| `register` | 10 / hour | address | `POST /api/auth/register` |
| `password` | 10 / hour | address, or session for password change | forgot-password, reset-password, verify-email, `POST /api/customer/password` |
| `payment` | 20 / 10 min | session | `POST /api/payments` |
| `reveal` | 30 / 10 min | session | licence reveal |

Client address: the `X-Forwarded-For` entry `TRUSTED_PROXY_HOPS` places from the right (default 1), so entries the client wrote
are ignored; `X-Real-IP` only when there is no `X-Forwarded-For`. Set `TRUSTED_PROXY_HOPS` to the number of proxies in front of
the app. Not covered: `resend-verification` (needs a session; the email boundary decides how often mail is sent) and back-off
beyond fixed windows. The `account` limiter lets someone who knows an email lock its sign-in for one window, never longer.

## Database

Migration `20261031000000_commerce_slice`: `LicenceAccessLog`, `RateLimitBucket` (additive; rollback SQL in its header).

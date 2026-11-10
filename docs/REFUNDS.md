# Cancellation and refunds (Phase 1B)

What the code does, what it deliberately does not do, and which decisions belong to the client.

## Order cancellation

One service (`repositories/orderCancellation.ts`) serves the customer (`POST /api/orders/<id>/cancel`) and the administrator
(`POST /api/admin/orders/<id>/cancel`, permission `orders:cancel`, confirm + reason, audited as `order.cancel`).

| Order state | Cancel? |
| --- | --- |
| `pending`, unpaid, unfulfilled, no payment started | Yes. Reserved keys go back to stock in the same transaction. |
| `payment_pending` (a payment is in flight) | No (409). A provider capture could still land; wait for the payment to fail. |
| paid / processing / fulfilled / completed | No (409). Money leaves only through a refund. |
| `cancelled` | Repeating the request is harmless (`already: true`). `cancelled` is final: no reopen. |

Ownership is checked on the server under the order lock; someone else's order is a 404. Cancel, pay and webhook all take the same
order lock, so a cancel racing a payment start or a "paid" webhook always ends in a consistent state (tested).

## Refunds

`Refund` is an append-only ledger (database trigger: no delete, no change to amount/payment/currency/reason/actor, a succeeded
refund is frozen). `refundable = payment amount - (requested + processing + succeeded refunds)`, computed under the order lock, in
integer cents. A failed refund gives its amount back.

```
request (admin, refunds:process)  ->  requested
send to the provider              ->  processing   (provider accepted; money NOT confirmed)
provider webhook refund.succeeded ->  succeeded    (only now: payment/order refunded or partially_refunded, licences withdrawn)
provider webhook refund.failed / no provider / provider error -> failed (retryable, same provider idempotency key = refund id)
```

A failed send records what is known about it in `providerStatus` (with `failureCode`):

| failureCode | providerStatus | Meaning |
|---|---|---|
| `provider_not_configured` | `not_sent` | No provider able to refund this payment; nothing left LicenseHub. |
| `provider_rejected` | `rejected` | The provider answered and did nothing (4xx, including rate limiting). |
| `provider_timeout` / `provider_error` | `unknown` | No clear answer (timeout, dropped connection, provider 5xx): the provider **may** have refunded. |

While a payment has a refund in `failed / unknown`, **no new refund can be requested on it** (`409 refund_outcome_unknown`): only retrying
that same refund is safe, because it reuses the refund id as the provider idempotency key. The Stripe adapter also tags each refund with
`metadata.licensehub_refund_id` and, before creating one, looks for an existing refund with that tag, so a retry after Stripe's 24-hour
idempotency window still cannot refund twice. Stripe API calls time out after 20 seconds.

**Customer refund requests** (Admin > Support > Approve) go through the same ledger with a fixed idempotency key per request. The request
becomes `approved`, and the customer gets the "approved" message and email, **only once the provider has accepted the refund** (it has
returned a refund reference, or confirmed it). A rejected, timed-out or unsent refund answers `502 refund_not_sent`: the request stays
`pending`, the customer is told nothing, and approving again retries the same refund.

* Endpoints: `POST /api/admin/payments/<id>/refunds` (Idempotency-Key header, `amountCents`, `reason`, `confirm`, optional `orderItemId`,
  `revealedAcknowledged`), `POST /api/admin/refunds/<id>/retry`. Only `super_admin` holds `refunds:process`.
* With no provider configured a refund is recorded as `failed / provider_not_configured`; LicenseHub never marks a refund succeeded
  without the provider saying so. The `fake` provider is refused in production and exists for development and tests only. The Stripe
  adapter (`src/server/commerce/providers/stripe.ts`, `docs/PAYMENTS-STRIPE.md`) implements `PaymentProvider.refundPayment` and maps
  Stripe's `refund.*` webhooks to `refund.succeeded` / `refund.failed` (with `providerRefundId`); it has not yet been run against Stripe.
* A refund the provider makes by itself (`payment.refunded`, cumulative total) is recorded as a succeeded ledger row for the difference.
* Licences: a refund of a whole line, or of the rest of the order, **revokes** that line's keys (never returned to the pool) and
  releases keys that were only reserved. A partial amount not tied to a line leaves licences alone.
* A key the customer has already seen (`delivered`): refused (`licence_revealed`) unless `REFUND_REVEALED_KEYS=allow` **and** the request
  acknowledges it.
* When the provider **confirms** a refund (never on request or acceptance), the customer is emailed once per refund (`refund_completed`,
  queued in the same transaction as the completion; dedupe key `refund-completed:<refundId>`): the amount, full or partial, and whether keys were
  withdrawn. It states no policy. Delivery needs SMTP (`docs/JOBS.md`); until then it waits in the outbox.

## Client decisions still needed (nothing below is assumed in code except where a default is stated)

1. Cancellation window, and whether unpaid orders may always be cancelled (today: always, until a payment starts).
2. Whether paid orders can be cancelled at all (today: no; refund only).
3. Whether revealed keys are refundable (today: **deny**, `REFUND_REVEALED_KEYS=deny`).
4. Refund period; full vs partial refunds (both supported); replacement-before-refund policy; defective-key policy (Phase 1B.4).
5. EU withdrawal / right-to-cancel handling for digital goods.
6. Who approves refunds (today: `super_admin` only; a threshold rule is not implemented) and the support/refund SLA.

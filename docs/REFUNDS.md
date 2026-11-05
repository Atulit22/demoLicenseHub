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

* Endpoints: `POST /api/admin/payments/<id>/refunds` (Idempotency-Key header, `amountCents`, `reason`, `confirm`, optional `orderItemId`,
  `revealedAcknowledged`), `POST /api/admin/refunds/<id>/retry`. Only `super_admin` holds `refunds:process`.
* **No real provider exists yet.** With none configured a refund is recorded as `failed / provider_not_configured`; LicenseHub never
  marks a refund succeeded without the provider saying so. The `fake` provider is refused in production and exists for tests only.
  A real adapter implements `PaymentProvider.refundPayment` and delivers `refund.succeeded` / `refund.failed` webhooks (with
  `providerRefundId`); see `docs/PAYMENT-PROVIDER-DECISION.md`.
* A refund the provider makes by itself (`payment.refunded`, cumulative total) is recorded as a succeeded ledger row for the difference.
* Licences: a refund of a whole line, or of the rest of the order, **revokes** that line's keys (never returned to the pool) and
  releases keys that were only reserved. A partial amount not tied to a line leaves licences alone.
* A key the customer has already seen (`delivered`): refused (`licence_revealed`) unless `REFUND_REVEALED_KEYS=allow` **and** the request
  acknowledges it.
* No email is sent; there is no email provider (`docs/EMAIL-PROVIDER-REQUIREMENTS.md`).

## Client decisions still needed (nothing below is assumed in code except where a default is stated)

1. Cancellation window, and whether unpaid orders may always be cancelled (today: always, until a payment starts).
2. Whether paid orders can be cancelled at all (today: no; refund only).
3. Whether revealed keys are refundable (today: **deny**, `REFUND_REVEALED_KEYS=deny`).
4. Refund period; full vs partial refunds (both supported); replacement-before-refund policy; defective-key policy (Phase 1B.4).
5. EU withdrawal / right-to-cancel handling for digital goods.
6. Who approves refunds (today: `super_admin` only; a threshold rule is not implemented) and the support/refund SLA.

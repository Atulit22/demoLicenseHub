# Order lifecycle safety nets

What happens when an order or payment does not follow the happy path, who is told, and what a person has to do. Every failure ends in
either an automatic recovery or an **exception** on Admin > Commerce > Exceptions; none is silent.

| Situation | Detected by | Automatic outcome | A person has to... |
|---|---|---|---|
| Customer never starts paying (D1) | job `releaseExpiredReservations` (every 10 minutes; a lapsed hold is also taken over by the next buyer at once) | After the 15-minute hold the order is **cancelled, reason "reservation expired"**; its keys return to stock. An order with a payment in flight is never touched. | nothing |
| Payment abandoned or webhook lost (C2) | job `settleStalePayments` (every 5 min), for payments older than hold (30 min) + 10 min | Asks the **provider** what happened and applies the answer through the normal event rules: paid -> paid and fulfilled; failed -> order failed, keys released. | nothing |
| Provider never settles it, 24 h (C2) | same job | Payment and order **failed**, keys released, customer emailed, exception `payment_stale` (warning). An *authorized* payment is never closed by the job: it raises an exception instead (the money is the provider's to capture or release). | check with the provider if the exception says so |
| Money arrives for an order that already failed or was cancelled (C4) | the paid event (webhook or the job) | The payment is recorded as paid (truthfully), **no licence is assigned**, a **full refund is requested and handed to the provider**, the customer is emailed, exception `late_capture` (critical). When the provider confirms the refund the exception closes itself and the payment shows refunded; the dead order stays failed. | resolve it if the refund fails or the provider cannot be reached (the refund stays *requested*/*failed* and the exception stays open) |
| Paid, but the licence could not be assigned (D2) | fulfilment after payment | Order is paid with fulfilment **failed**; customer gets a "short delay" email; exception `fulfilment_failed` (critical). | restock, then **Retry fulfilment** on the order page (idempotent). On success the customer gets "your licence is ready", the exception closes itself. |

Notes

- **Refund policy for late captures is automatic and full.** There is no order and no licence to keep, so the only sensible outcome is to return
  the money. It does not depend on the revealed-key policy (no key was ever assigned). If the business wants something else, change
  `recordLateCapture` in `src/server/repositories/payments.ts`.
- **Emails** go through the outbox (docs/JOBS.md), inside the same transaction as the change that causes them. They never contain a licence
  key. With no mail provider configured they wait in the outbox. Company footer details are not supplied yet (TODO J1).
- **Exceptions** are raised idempotently (`dedupeKey`), so a job that sees the same problem every run makes one row. Resolving one by hand
  needs a reason and is audited (`exception.resolve`). The full inbox with more types, filters and alerts is backlog E1/G3.
- `settleStalePayments` needs a provider that can answer `retrievePayment`. The development fake provider only knows payments it created
  in the same process, so against it the job usually reports "unknown" and the 24-hour give-up applies.

## Fraud and trust controls (B4, C6)

- **Verified email (B4):** an order cannot be placed, nor a payment started, until the customer's email is verified (`403 email_not_verified`);
  nothing is reserved for an unproven address. The checkout shows a notice with "Send the link again".
- **Spend limits (C6)**, off unless configured (the amounts are a business decision and none is built in):
  `FRAUD_FIRST_ORDER_CAP_CENTS` (a customer who has never paid cannot place an order above it) and `FRAUD_DAILY_SPEND_CAP_CENTS` (the last
  24 hours of live orders plus the new one cannot exceed it). Totals include tax. Failed and cancelled orders do not count. A malformed value
  switches commerce off with a reason on the Configuration page rather than being ignored.
- Provider-side risk rules (3-D Secure, radar) belong to the real provider adapter (C1) and are not part of this build.

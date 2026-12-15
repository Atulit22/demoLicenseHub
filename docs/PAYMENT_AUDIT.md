# Payment audit (2026-12-15)

Scope: Stripe and PayPal integrations on `release/tresbizz-launch`. Everything below was checked in code and by tests against **stubbed or fake providers**. No real Stripe or PayPal call has been made.

## Principles confirmed in code
- The amount is always the order's stored server total; no client amount, price, status or key choice is accepted (integration: "client-supplied price, total, amount, status or key choice is rejected").
- Browser success is never trusted: Stripe confirms only through the signed webhook (or a server read of the session by the reconciliation/stale jobs); PayPal captures server-side and re-reads PayPal.
- Fulfilment is manual: payment marks the order paid and holds the key; staff approve before any key is delivered.
- Payment status and order status are separate and move only through `applyProviderEvent` and the state machines.

## Stripe

| Requirement | Evidence | Status |
|---|---|---|
| Server-side API use, key handling | `providers/stripe.ts`: key only server side, `Idempotency-Key` on writes, 20 s timeout, 4xx = not done, 5xx/timeout = unknown | VERIFIED (unit, integration with stub) |
| Checkout creation, server price | Session built from the stored order total; `paymentId`/`orderId` in metadata | VERIFIED (stub) |
| Webhook signature, raw body | HMAC-SHA256 over the raw string, constant-time compare, 5 min tolerance | VERIFIED (unit, contract integration) |
| Duplicate / concurrent events | Unique (provider, eventId); six simultaneous deliveries settle once | VERIFIED |
| Out-of-order events | Expiry after paid does not undo payment; paid after failed is a late capture (refund requested) | VERIFIED |
| Failed / delayed payment | `async_payment_failed`, `async_payment_succeeded`, `expired` mapped | VERIFIED (stub) |
| Interrupted checkout | Leaving the page expires the session; restore-basket tolerates closed/unreachable Stripe | VERIFIED (stub) |
| Refunds, partial refunds | Refund ledger; `refund.*` completes only when Stripe says `succeeded`; ambiguous outcomes recorded as failed, retry adopts the existing refund | VERIFIED (stub) |
| Disputes / external refunds | Provider cases with refund hold; object read back from Stripe | VERIFIED (stub) |
| Reconciliation | Hourly `reconcilePayments` and `settleStalePayments` | VERIFIED (stub) |
| Duplicate orders / licences | Idempotency key per payment, one payment per order, keys allocated once | VERIFIED |
| Real Stripe account | none | REQUIRES CREDENTIALS |

## PayPal

| Requirement | Evidence | Status |
|---|---|---|
| Credentials / environment | `PAYPAL_ENVIRONMENT` never defaulted; `live` refused in staging mode; IDs shape-validated | VERIFIED (unit) |
| Order creation | Server creates the order with the server total; `PayPal-Request-Id` | VERIFIED (stub) |
| Server-side capture | Capture only while payment is open and keys still held (2 min margin) | VERIFIED (integration) |
| **Merchant verification** | `PAYPAL_MERCHANT_ID` check on payee (new) | IMPLEMENTED, NOT VERIFIED against PayPal |
| Amount and currency | Event amount and currency must equal the payment; mismatch is rejected, remembered and stays rejected on replay; only 2-decimal currencies accepted | VERIFIED |
| Webhook verification | PayPal `verify-webhook-signature` with `PAYPAL_WEBHOOK_ID`, raw body byte for byte, https `*.paypal.com` cert URL, 4-day window; PayPal unreachable gives 503 | VERIFIED (stub) |
| Duplicate events, repeated capture | Event id ledger; deterministic capture event ids; concurrent and sequential captures capture once | VERIFIED |
| Failed / pending / denied | DENIED/DECLINED fail the order; later COMPLETED is a late capture, never a licence; PENDING waits | VERIFIED (stub) |
| Ambiguous capture / PayPal down | Re-read PayPal, pay once, never capture twice | VERIFIED (stub) |
| Refunds, partial | Refund to the capture with marker; retry adopts PayPal's refund; PayPal-dashboard refunds become provider cases | VERIFIED (stub) |
| Reconciliation | Agreement raises nothing; PayPal-only refund reported; lost capture is a late capture | VERIFIED (stub) |
| Real PayPal sandbox/live | none | REQUIRES CREDENTIALS |

## Webhook pipeline (both providers)
Verify, persist event id (unique), apply under the order lock, roll back on failure so a retry succeeds (integration "rollback"), acknowledge only when durably handled; unknown payment gets 404 so the provider retries; activity events that cannot be read back get 503. Concurrent delivery of the same event: processed once. VERIFIED (integration, stubs).

## What the sandbox runs still have to prove
Real payload shapes (notably that PayPal includes `payee.merchant_id`), real signature acceptance, webhook timing, decline triggers, and real refunds. Checklists: `docs/PAYMENTS-TEST-RUNS.md`, `docs/PAYMENTS-STRIPE.md` section 3, `docs/PAYMENTS-PAYPAL.md` section 4.

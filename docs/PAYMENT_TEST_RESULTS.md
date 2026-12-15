# Payment test results (2026-12-15)

**No real payment has been tested.** Every result below is against a stubbed Stripe/PayPal API or the development fake provider. Real-credential testing: REQUIRES CREDENTIALS.

| Suite | Result |
|---|---|
| Unit: `providers/stripe.test.ts` (signature, mapping, refunds, resolveActivity) | pass |
| Unit: `providers/paypal.test.ts` (22 tests, 3 new for merchant verification) | 22 / 22 pass |
| Integration: `stripe.integration.ts` | pass |
| Integration: `stripeContract.integration.ts` (no signature, replayed signature, malformed payload, six concurrent deliveries, out-of-order, provider rejections, timeout) | pass |
| Integration: `stripeRecovery.integration.ts` | pass |
| Integration: `paypal.integration.ts` (successful, declined, cancelled, expired hold, webhook capture, denied then late completed, refunds, dashboard refund, reconciliation, concurrent buyers, PayPal down, ambiguous capture and refund, concurrent identical webhook) | pass |
| Integration: `payments.integration.ts` (idempotency, concurrency, duplicate webhooks, amount/currency mismatch, out of order, rollback) | pass |
| Integration: `paymentStart.integration.ts` (reservation, races, tampered totals) | pass |
| Whole integration suite | 777 / 777 |
| Browser checkout with the fake provider | 131 / 131 |

## Requested scenarios

| Scenario | Covered by | Result |
|---|---|---|
| Stripe success, failure, invalid signature, duplicate, concurrent, duplicate checkout, refund, mismatch | stripe, stripeContract, payments integration | pass |
| PayPal success, failed capture, invalid verification, duplicate, wrong amount, wrong currency, refund, repeated capture | paypal integration, paypal.test, payments integration | pass |
| PayPal wrong merchant | paypal.test (new) | pass (stub) |

## Not tested
Live or sandbox Stripe and PayPal traffic, real webhook delivery and retries, 3-D Secure, real refund settlement, PayPal's real payload shapes, real SMTP delivery of payment notifications.

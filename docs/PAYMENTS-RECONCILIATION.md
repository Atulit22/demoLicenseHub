# Payment reconciliation

Job `reconcilePayments` (`src/server/jobs/reconcilePayments.ts`), hourly at minute 30 (`netlify/functions/jobs-reconcile-payments.mts`), lease 15 minutes, watched by the
job-heartbeat alert. Works for every provider: each payment is checked with the provider recorded on it, so Stripe and PayPal payments, and payments of a retired provider
listed in `PAYMENT_PROVIDERS_RETIRED`, are all covered.

## What it checks

Payments created, refunded or changed in the last 7 days, status paid, partially refunded, refunded or failed, with a provider reference; at most 200 per run (most
recent first), the rest on later runs.

| Finding | Action |
|---|---|
| LicenseHub says failed, provider says paid | Late capture, through the normal event path: recorded, refund requested, exception raised. Same rule as a webhook. |
| LicenseHub says paid or refunded, provider says not paid | Critical exception `payment_reconciliation_mismatch`. Nothing changed. |
| Amount or currency differs | Critical exception `payment_reconciliation_mismatch`. Nothing changed. |
| Provider's refunded total differs from the refund ledger's succeeded total (refunds still processing are allowed for) | Warning exception `payment_refund_mismatch` (a dashboard refund or a lost webhook). |
| Provider transaction id (Stripe payment intent, PayPal capture id) not stored | Stored. |

Exceptions are raised once per payment and finding, and close themselves when a later run agrees again. The job never refunds, captures or re-delivers on its own, apart
from the late-capture rule above.

## When an exception appears

Open the order and the payment at the provider (Admin > Payments shows the provider and transaction id). Decide from the provider's record before refunding or
re-delivering anything. A refund made in the provider dashboard should also appear as a provider case; record it there.

The run summary (Admin > Jobs) counts checked, matched, mismatched, refund mismatches, late captures, transaction ids stored, provider errors and skipped payments. A
provider error leaves the payment for the next run.

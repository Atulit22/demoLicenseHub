# PayPal Checkout (Orders v2)

Status 2026-12-10: implemented and tested against a **stubbed** PayPal API (`src/server/commerce/providers/paypal.test.ts`, `src/server/services/paypal.integration.ts`).
It has **not** yet talked to the real PayPal sandbox; section 4 is that run. Do not put live credentials anywhere until that run is clean and the owner has approved production.

Stripe is unchanged and runs beside PayPal on the same order, payment, licence-reservation and refund code. See `docs/PAYMENTS-STRIPE.md` for Stripe and
`docs/PAYMENTS-RECONCILIATION.md` for the hourly cross-check of both.

## 1. Configuration

All names are in `.env.example`. Values come from your local environment (or the host's secret store); never commit them.

| Variable | Required | Meaning |
|---|---|---|
| `PAYMENT_PROVIDERS` | yes | Comma-separated, in checkout display order, e.g. `stripe,paypal`. Unknown names keep commerce closed. `PAYMENT_PROVIDER` (single) still works when this is empty. |
| `PAYMENT_PROVIDERS_RETIRED` | no | Providers no longer offered whose webhooks and refunds must still work for older orders. |
| `PAYPAL_CLIENT_ID` | yes, if `paypal` is listed | REST app client id (developer.paypal.com > Apps & Credentials). Public: it is sent to the browser to load the SDK. |
| `PAYPAL_CLIENT_SECRET` | yes, if `paypal` is listed | REST app secret. Server only. `deploy:check-env` refuses it under a `NEXT_PUBLIC_` name and refuses reuse as another secret. |
| `PAYPAL_WEBHOOK_ID` | yes, if `paypal` is listed | The id PayPal shows for the webhook registered in section 2. Every webhook is verified against it. |
| `PAYPAL_ENVIRONMENT` | yes, if `paypal` is listed | `sandbox` or `live`. Never defaulted. Must match the app the credentials belong to. `live` in staging mode fails `deploy:check-env`; `sandbox` in production warns. The demo refuses anything but `sandbox`. |
| `PAYPAL_BRAND_NAME` | no | Shop name shown on PayPal's approval page. |
| `PAYPAL_MERCHANT_ID` | no (recommended for live) | Your PayPal Merchant ID. When set, an order whose payee is any other merchant is refused (`payee_mismatch`). Confirm in the sandbox run that PayPal returns `payee.merchant_id`. |

Sandbox API base: `https://api-m.sandbox.paypal.com`. Live: `https://api-m.paypal.com`. Chosen by `PAYPAL_ENVIRONMENT` only.

Admin > Configuration shows which providers are offered, whether PayPal is sandbox or live, and any configuration problem. The readiness list names PayPal when it is offered.

## 2. Webhook

Register one webhook on the REST app, URL `https://<site>/api/payments/webhook/paypal`, with exactly these events (`PAYPAL_WEBHOOK_EVENTS` in `src/server/commerce/providers/paypal.ts`):

```
CHECKOUT.ORDER.APPROVED            PAYMENT.CAPTURE.REFUNDED
CHECKOUT.PAYMENT-APPROVAL.REVERSED PAYMENT.CAPTURE.REVERSED
PAYMENT.CAPTURE.COMPLETED          PAYMENT.REFUND.FAILED
PAYMENT.CAPTURE.PENDING            CUSTOMER.DISPUTE.CREATED
PAYMENT.CAPTURE.DENIED             CUSTOMER.DISPUTE.UPDATED
PAYMENT.CAPTURE.DECLINED           CUSTOMER.DISPUTE.RESOLVED
```

Copy the webhook id into `PAYPAL_WEBHOOK_ID`. For local testing PayPal needs a public HTTPS URL; use a tunnel to your dev server, or rely on the return-page capture (section 3), which works without webhooks.

Verification: every event is checked with PayPal's `POST /v1/notifications/verify-webhook-signature`, with the raw request body passed through byte for byte (PayPal warns that
re-serialising it can break verification). Missing transmission headers, a certificate URL outside `https://*.paypal.com`, a transmission time more than 4 days off, or a
non-`SUCCESS` answer: 400, nothing recorded. PayPal unreachable: 503, so PayPal retries (it retries failed deliveries for about 3 days).

## 3. How a PayPal payment flows

1. The customer picks PayPal at checkout. The page loads the PayPal JS SDK (`intent=capture`, `commit=true`) and renders PayPal's buttons.
2. Clicking the button places the LicenseHub order (keys reserved, as for Stripe) and calls `POST /api/payments` with `provider: "paypal"`. The **server** creates the PayPal order
   (`POST /v2/checkout/orders`, amount and currency from the order, never from the browser) and returns its id to the SDK.
3. The customer approves in PayPal's window. Approval is **not** payment. The browser calls `POST /api/payments/capture` with only the LicenseHub order id.
4. The server captures only when the payment is still pending, the order is still awaiting payment, and the reserved keys are held for at least 2 more minutes
   (`CAPTURE_HOLD_MARGIN_MS`), checked under the order lock. Then `POST /v2/checkout/orders/{id}/capture` with `PayPal-Request-Id: capture-<paymentId>`.
5. The capture result goes through the same event path as a Stripe webhook: `COMPLETED` marks the order paid and keeps its reserved keys held; **no key is assigned or delivered until staff approve the order** (always manual: `docs/CHECKOUT.md`); `PENDING` waits;
   declined funding returns 402 and the customer can pick another funding source in the same PayPal window.
6. The capture id is stored as `Payment.providerTransactionId` (shown in Admin > Payments and on the order) for matching PayPal's reports.

Backstops, so a closed browser does not lose a payment:

- The return page (`/checkout/return?token=…&PayerID=…`) captures once if the popup flow fell back to a redirect.
- `CHECKOUT.ORDER.APPROVED` webhook: the server captures with the same rules and the same request id.
- `PAYMENT.CAPTURE.COMPLETED` webhook: confirms a capture whose response was lost.
- The stale-payment job reads PayPal for old pending payments; an order still uncaptured after the hold is closed as `checkout_abandoned`.

Cancellation: closing the PayPal window or "Cancel" releases the order back to the basket and closes the attempt locally. PayPal has no "expire order" call, so safety
rests on the hold rule in step 4: an approval that arrives after the keys were released is never captured. If PayPal still reports money taken for a closed order (should
not happen), it is a late capture: recorded, refunded automatically, and raised as an exception for staff.

Fulfilment is manual by default: a successful capture never delivers a licence (see step 5).

Duplicates: one PayPal order per payment (`PayPal-Request-Id: create-<key>`); one capture per payment (request id plus `ORDER_ALREADY_CAPTURED` handled by reading the order);
webhook events deduplicated in `PaymentWebhookEvent` on (provider, event id); fulfilment is idempotent; keys are allocated once per order line.

Refunds: Admin and customer refund requests use the same refund ledger as Stripe. A PayPal refund is `POST /v2/payments/captures/{captureId}/refund` with
`PayPal-Request-Id: refund-<refundId>` and our marker in `custom_id`; before posting, the capture's existing refunds are checked for that marker, so a retry never
refunds twice. Partial refunds are supported; over-refunding is refused before PayPal is called. A refund made in the PayPal dashboard, a reversal or a dispute
arrives as a webhook without our marker and becomes a provider case for staff, as Stripe's do.

Content-Security-Policy: `/checkout` alone allows `https://www.paypal.com`, `https://*.paypal.com` and `https://*.paypalobjects.com` for scripts, connections and frames.
The CSP is report-only today (T4); check the report endpoint during the sandbox run for anything PayPal loads that is still missing.

## 4. Sandbox run (T11): checklist

Use sandbox credentials and sandbox buyer accounts only (developer.paypal.com > Testing Tools > Sandbox Accounts). No real money. A disposable database as in
`docs/PAYMENTS-STRIPE.md` "Local Stripe test-mode run".

Environment: `PAYMENT_PROVIDERS=stripe,paypal` (or `paypal` alone), the four `PAYPAL_*` variables with `PAYPAL_ENVIRONMENT=sandbox`, `COMMERCE_ENABLED=true`.

| # | Do | Expect |
|---|---|---|
| 1 | Buy one product with a sandbox personal account | Order **paid but unfulfilled**, no key visible to the customer, "payment received" email, capture id on the order in Admin, `PAYMENT.CAPTURE.COMPLETED` recorded as duplicate/applied with no assignment. Then Approve in Admin > Orders: key visible, "licence ready" email, one assignment. |
| 2 | Same, but close the tab right after approving | The `CHECKOUT.ORDER.APPROVED` webhook (or the stale job) captures; order paid once. |
| 3 | Decline: use the sandbox card that triggers a decline, or the negative-testing setting on the buyer account | 402 message, no key allocated, a retry with another funding source succeeds. |
| 4 | Cancel in the PayPal window | Basket restored, order released, no capture at PayPal. |
| 5 | Approve, then wait past the reservation hold before capturing (shorten the hold locally) | Capture refused (409), nothing taken at PayPal. |
| 6 | Webhook dashboard: "Resend" an already delivered event | 200, recorded as duplicate, nothing changes. |
| 7 | Send a forged body to the webhook URL (curl) | 400, nothing recorded. |
| 8 | Partial refund from Admin, then refund the rest | Two refunds at PayPal, order `partially_refunded` then `refunded`; refund webhooks recorded as duplicates. |
| 9 | Refund from the PayPal dashboard | Provider case raised in Admin; nothing refunded twice. |
| 10 | Open a dispute from the sandbox buyer | Dispute provider case raised. |
| 11 | Run `reconcilePayments` (Admin > Jobs) | No mismatch for the orders above; transaction ids stored. |
| 12 | Repeat 1 and 8 with Stripe test mode in the same build | Stripe unaffected; each refund goes to the provider that took the payment. |

Record the date, who ran it, and any difference from "Expect" in this file.

## 5. Known limits

- Real PayPal behaviour (payload shapes, sandbox decline triggers, webhook timing) is assumed from PayPal's documentation and stubbed in tests until the run above.
- Only two-decimal currencies are accepted for PayPal (`PAYPAL_CURRENCIES`); others are refused before an order is created.
- Webhooks older than 4 days by transmission time are refused; PayPal's own retries finish within about 3 days.
- PayPal "Pay Later", Venmo and card fields are whatever the standard Buttons component shows; no advanced card fields are integrated.

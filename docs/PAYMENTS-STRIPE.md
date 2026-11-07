# Going live: payments (Stripe) and email (SMTP)

Both integrations are built and tested against stubs and real PostgreSQL. Neither moves money or sends mail until you configure it.
Choosing Stripe is still your decision (see `PAYMENT-PROVIDER-DECISION.md`): if you choose another provider, it plugs in behind the same
`PaymentProvider` interface (`src/server/commerce/payment.ts`) and nothing else changes.

## 1. Stripe

What the code does (`src/server/commerce/providers/stripe.ts`):

- **Hosted Stripe Checkout**. Card details and 3-D Secure stay on Stripe; LicenseHub never sees a card.
- The amount is always the order's stored server-side total. Every API write carries an idempotency key (payment and refund), so retries never charge or refund twice.
- Webhooks are verified (HMAC-SHA256 over the raw body, 5-minute replay window) before anything is read, and every event id is processed once.
- Events used: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`,
  `checkout.session.expired`, `refund.created`, `refund.updated`, `refund.failed`. Anything else is acknowledged and ignored.
- A paid event fulfils the order straight away (keys assigned, invoice numbered, "licence ready" email queued).

What you need to do:

1. A Stripe account for the selling entity, with **written confirmation from Stripe that it accepts licence-key resale** for your catalogue.
2. In the Stripe dashboard: Developers > API keys. Copy the **secret key** (`sk_test_...` first, `sk_live_...` later). A restricted key
   (`rk_...`) with write access to Checkout Sessions and Refunds, read access to Checkout Sessions, also works.
3. Developers > Webhooks > Add endpoint: `https://<your-site>/api/payments/webhook/stripe`, with the seven events above. Copy its
   **signing secret** (`whsec_...`).
4. Environment (never in git):
   ```
   PAYMENT_PROVIDER=stripe
   PAYMENT_SECRET_KEY=sk_test_...
   PAYMENT_WEBHOOK_SECRET=whsec_...
   PAYMENT_HOLD_MINUTES=30        # 30 to 120 (enforced); the Stripe checkout page stays open exactly this long
   ```
5. Admin > Configuration must show **Stripe, test mode**. Run the test-mode checklist below, then swap in live keys.

Test-mode checklist (use Stripe's test cards): successful card; declined card (`4000 0000 0000 0002`); 3-D Secure card (`4000 0027 6000 3184`);
abandon the page and let the session expire (order fails, key returns to stock); a full and a partial refund from Admin > Orders; a refund
request approved from Admin > Support; resend a webhook from the Stripe dashboard (must be reported as a duplicate, nothing changes).

Not yet handled automatically: **disputes / chargebacks** (manage them in the Stripe dashboard; the order history and licence reveal log are your
evidence) and **payout reconciliation** (use Stripe's reports alongside Admin > Reports CSV).

## 2. Email (SMTP)

`src/server/mail/smtp.ts` sends both the transactional outbox (order, support, refund emails, retried with backoff by the `send-emails` job)
and the token emails (verify email, password reset, admin invitation). Any provider with SMTP works: Amazon SES, Postmark, Resend, SendGrid, Mailgun.

1. Choose the provider and verify your sending domain with it (SPF, DKIM and DMARC DNS records).
2. Environment:
   ```
   SMTP_URL=smtps://USER:PASSWORD@smtp.provider.com:465
   MAIL_FROM="LicenseHub <no-reply@your-domain>"
   ```
3. Admin > Configuration must show **SMTP (real delivery)**. Register a test account and confirm the verification email arrives.
4. Schedule the jobs (docs/JOBS.md), at least `send-emails` every minute: `POST /api/internal/jobs/send-emails` with `Authorization: Bearer $JOBS_SECRET`.

## 3. Also required before taking real orders

- `TAX_RULES_JSON` from your tax adviser, `ENCRYPTION_KEY` (32 random bytes, base64; back it up separately from the database: without it,
  stored licence keys cannot be decrypted), `COMMERCE_ENABLED=true`.
- Admin > Business settings: legal name, address, VAT/registration numbers, support email (printed on invoices; nothing is pre-filled).
- Approved Terms of Sale / privacy / refund text (`src/lib/legal.ts` holds placeholders).
- `/api/health` wired to your uptime monitor; database backups as in `docs/OPERATIONS.md`.

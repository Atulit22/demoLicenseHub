> **Partly stale (checked 2026-11-10).** Statements below that checkout, refunds, a payment adapter or SMTP do not exist are out of date; current status is in [LAUNCH-ROADMAP.md](LAUNCH-ROADMAP.md). The "who must decide" content still applies.

# Transactional email: requirements

**Status: NO PROVIDER SELECTED.** Resend, Postmark, Amazon SES, SendGrid, Mailgun and Brevo are all realistic candidates; none is
hard-coded and none should be until the business picks one. This document is what the choice must satisfy and what the code must
grow into.

## 1. What exists today (authoritative: `src/server/auth/email.ts`)

* `EmailSender` has **two** methods: `sendVerificationEmail` and `sendPasswordResetEmail`. Both take `{ to, name, token, expiresAt }`.
  It is an *authentication-token* boundary, **not** a general transactional-email system: it has no templates, no subject/body model,
  no message ids, no delivery status, no retry and no way to send order, delivery or refund messages.
* Implementations: `unconfiguredSender` (default everywhere except `NODE_ENV=development`; **drops the message** and logs only that it was dropped),
  `MemoryEmailSender` (tests), `devOutbox` (development only, readable at `/api/dev/outbox`, 404 elsewhere; holds raw tokens, development only).
* Consequence: **in production nobody can verify an address or reset a password** until a provider is wired in. Registration works; verification links never leave the server.

## 2. Messages the complete product needs

| Message | Trigger | Depends on |
| --- | --- | --- |
| Email verification | registration, resend | exists (token only) |
| Password reset | forgot-password | exists (token only) |
| Order confirmation | order created | checkout + payment (not enabled) |
| Payment confirmation / receipt | payment paid | payment provider |
| Licence access notification | fulfilment complete | fulfilment (keys are **never** put in the email body; the message links to the signed-in account area where the audited reveal lives) |
| Refund initiated / completed / failed | refund workflow | refund ledger + provider |
| Replacement approved / delivered | recovery workflow | support/recovery case system |
| Support case received / resolved | support system | support system |
| Admin alerts (low stock, fulfilment failure) | inventory / fulfilment | alerting design |

Design rule: customer emails are **notifications that point to the account area**; raw licence keys are never emailed or logged.

## 3. Provider requirements (the choice must meet all of these)

* Transactional API (HTTPS, API key) with **idempotency or a message id** we can store, so a retried send does not duplicate an email.
* **Verified sending domain** for the production domain, with **SPF**, **DKIM** and a **DMARC** record (start `p=none` with reporting, move to `quarantine`/`reject` once clean). Separate sending subdomain recommended so marketing/transactional reputations do not mix.
* Sender identity (`From` name/address) and a monitored **reply-to / support** address.
* **Delivery events**: delivered, bounced (hard/soft), complained. Webhook with **signature verification**. Hard bounces and complaints must suppress further sends to that address.
* **Retry behaviour**: provider-side retries for transient failures; application-side policy for a send that fails after a payment/refund event (the business event must not be lost or repeated: outbox pattern with a unique key per (event, recipient)).
* **Rate limits** appropriate to launch volume; EU data-residency/processing terms and a DPA (GDPR) **[client/legal to confirm]**.
* Sandbox / test mode, or a dedicated test domain, so staging never emails real customers.
* Secrets only in the host's secret store; never in git, logs, audit records or fixtures.

## 4. Environment variables (provider-neutral; names to be finalised when the provider is chosen)

None are defined in `.env.example` yet, deliberately: adding placeholders for an unselected provider would only imply it is configured.
When selected, expect: a provider key (selects the sender, like `PAYMENT_PROVIDER`), the API secret, the webhook signing secret, `From`/reply-to
addresses, and the public site URL already present as `NEXT_PUBLIC_SITE_URL`.

## 5. Build order after selection (one complete milestone)

1. Widen the sender boundary: typed messages (kind + data, no raw HTML in callers), template rendering with plain-text and HTML parts, provider-neutral `send()` returning a message id.
2. Keep `unconfiguredSender` for local runs; production start-up validation fails loudly if commerce is enabled and no sender is configured.
3. Persist an **email outbox** (event key unique) written in the same transaction as the business change; a worker sends and records status.
4. Provider adapter + signed delivery webhook (bounce/complaint suppression list).
5. Tests in provider sandbox: verification, reset, order, receipt, licence-ready, bounce handling.

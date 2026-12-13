# External SMTP verification (procedure)

**Status: BLOCKED.** No `SMTP_URL` / `MAIL_FROM` for a real provider exists in the local environment. What has been verified is only the application's SMTP transport and the outbox worker against a **local sink** (`src/server/mail/smtpOutbox.integration.ts`, `docs/verification/` R-series). A local sink says nothing about authentication, TLS, rate limits, SPF/DKIM/DMARC, bounces or inbox placement, and must never be recorded as external verification.

Keep the credentials in your local environment (`.env.local`, never committed, never pasted into chat or a report).

## 1. Prerequisites (you provide)

| Item | Notes |
|---|---|
| An SMTP provider account | Any provider with SMTP submission (Postmark, SES, Resend, SendGrid, Mailgun). Creating an account that costs money is APPROVAL REQUIRED. |
| A sending domain with the provider's DNS records | SPF, DKIM and a DMARC policy published and shown as verified by the provider. |
| A dedicated **test mailbox** you own | Used for every send below. No real customer address is ever used. |
| `SMTP_URL`, `MAIL_FROM` | `smtps://USER:PASSWORD@host:465` or `smtp://USER:PASSWORD@host:587` (STARTTLS); `MAIL_FROM="Tresbizz <no-reply@your-domain>"`. |

## 2. Step A: provider connection (no application data)

```sh
npm run smtp:verify -- --offline                      # shape only, no network
npm run smtp:verify                                   # connects and authenticates, sends nothing
npm run smtp:verify -- --send-to <test mailbox>       # sends ONE marked message through the application's own transport
```

Pass: the script prints PASS for connection and for provider acceptance and exits 0. It never prints the URL or password. Acceptance by the provider is not delivery; continue with step B.

## 3. Step B: the received message (evidence from the mailbox)

Open the message in the test mailbox and record, without copying any secret:

1. It arrived in the **inbox** (not spam). Note the provider's activity log entry as well.
2. In "Show original": `SPF=pass`, `DKIM=pass`, `DMARC=pass`, aligned with the `MAIL_FROM` domain.
3. The `Message-ID` is `<smtp-verify-...@your-domain>`, the sender is exactly `MAIL_FROM`, the body contains no order, customer or licence data.

## 4. Step C: the real outbox on a staging or local run with the real provider

Use a **test** order on a local or staging instance (Stripe test mode / PayPal sandbox or a test payment, customer email = the test mailbox). Never use a production database for this.

| Check | How | Pass |
|---|---|---|
| Receipt | complete a test payment | one receipt arrives; outbox row `sent`, provider message id stored; **no licence key** in it |
| Welcome (staff-triggered, optional) | Admin > Order > "Send welcome email" with a reason | one welcome arrives; separate outbox row and `order.welcome_email` audit record; nothing assigned |
| Licence email | staff select the key and approve | one licence email arrives only after the approval; audit record present |
| Duplicate protection | run the `sendEmails` job twice at once (`POST /api/internal/jobs/sendEmails`, two parallel calls) | no message arrives twice (the outbox id is the Message-ID) |
| Temporary failure | set a wrong password in `SMTP_URL`, trigger the job | message stays `pending`, `attempts` rises, `nextAttemptAt` follows 1, 2, 4 ... minutes; restore the password and it is delivered |
| Permanent failure and resend | keep it failing until `dead` (8 attempts, or follow docs/JOBS.md) | `email_dead` exception on Admin > Exceptions; "Send again" with a reason writes `email.retry`, the message is delivered once |
| Bounce | send one test to an address the provider treats as invalid (the provider's documented bounce test address) | the provider reports the bounce; record how it appears (the application does not yet ingest bounces: see limits) |

## 5. Limits to record with the result

* The application has no bounce or complaint webhook; bounces are visible only in the provider's dashboard.
* One provider, one mailbox provider (for example Gmail) is not a deliverability survey.
* Record the date, provider, domain, commit hash, fingerprint and who ran it. Mark the ledger row **VERIFIED (external provider, test mailbox)** only when steps A, B and C all pass; otherwise it stays BLOCKED or IN PROGRESS.

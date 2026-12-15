# Pre-launch integration: webhooks, SMTP, UAE tax, seller identity

Written 2026-12-15 on `release/tresbizz-launch`. **Nothing here has been verified against live Stripe, PayPal or an SMTP provider**: no real credentials exist yet.
`COMMERCE_ENABLED` stays `false` until every item in section 7 is done and the sandbox runs (docs/PAYMENTS-TEST-RUNS.md) are clean.

## 1. Production webhook URLs

The URL is `<NEXT_PUBLIC_SITE_URL>/api/payments/webhook/<provider>`. Today the production site is `https://tresbizz.vercel.app`, so:

| Provider | URL |
|---|---|
| Stripe | `https://tresbizz.vercel.app/api/payments/webhook/stripe` |
| PayPal | `https://tresbizz.vercel.app/api/payments/webhook/paypal` |

**If a custom domain is attached before launch, register the endpoints on the custom domain instead** (and set `NEXT_PUBLIC_SITE_URL` to it). Registering on the `vercel.app` host and then moving the domain silently breaks payments.
Neither endpoint is registered yet; do not treat them as registered until the provider dashboard shows a successful delivery.

Code facts (checked in `providers/stripe.ts`, `providers/paypal.ts`, `services/handlers.ts`, `repositories/payments.ts`):

- The signature is verified over the **raw body** before anything is read. Stripe: HMAC-SHA256 with `PAYMENT_WEBHOOK_SECRET`, 5-minute replay window. PayPal: `POST /v1/notifications/verify-webhook-signature` with `PAYPAL_WEBHOOK_ID`; PayPal unreachable gives 503 so it retries, never an unverified acknowledgement.
- Bad signature: 400, nothing recorded. Verified but irrelevant event: 200 `ignored`. Unknown payment: 404 (provider retries). Storage failure: 5xx (provider retries).
- Replay protection: `PaymentWebhookEvent` is unique on (provider, event id); a repeat answers `duplicate` and changes nothing. Out-of-order events are refused by the payment state machine rather than applied.
- Payment status and order status are separate columns, moved together only through `applyProviderEvent`; refunds go through their own ledger.
- Fulfilment is always manual: a paid event marks the order paid and queues "payment received"; staff approve before any licence key is released.

## 2. Stripe: events and dashboard steps

Events (12): `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `refund.created`, `refund.updated`, `refund.failed`, `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`, `charge.dispute.funds_withdrawn`, `charge.dispute.funds_reinstated`.

| Event | Effect |
|---|---|
| completed (paid) | payment paid, order paid |
| completed (unpaid) / async_payment_succeeded / async_payment_failed | pending, then paid or failed |
| expired | payment failed (this is the cancellation / abandoned path), keys returned |
| refund.* with our metadata | refund ledger; payment/order become (partially) refunded only when Stripe reports `succeeded` |
| refund.* without our metadata, dispute.* | recorded as a provider case, refunds held, staff alerted |

Steps (do test mode first, then repeat in live mode: the two modes have separate keys, endpoints and secrets):
1. Stripe Dashboard > Developers > Webhooks (Workbench: Event destinations) > Add endpoint/destination.
2. Events from **your account**; payload style **snapshot**; pick the API version deliberately and write it down.
3. Select exactly the 12 events above. Endpoint URL: section 1.
4. Save, reveal the **Signing secret** (`whsec_...`). Put it in Vercel as `PAYMENT_WEBHOOK_SECRET` with `PAYMENT_SECRET_KEY` (`sk_live_...` or a restricted `rk_live_...` key) from the same mode.
5. Use "Send test webhook" only to see the 404 `unknown_payment` answer (proves signature passes); real verification is a test-mode checkout (docs/PAYMENTS-STRIPE.md section 3).

## 3. PayPal: events and dashboard steps

Events (12, `PAYPAL_WEBHOOK_EVENTS`): `CHECKOUT.ORDER.APPROVED`, `CHECKOUT.PAYMENT-APPROVAL.REVERSED`, `PAYMENT.CAPTURE.COMPLETED`, `PAYMENT.CAPTURE.PENDING`, `PAYMENT.CAPTURE.DENIED`, `PAYMENT.CAPTURE.DECLINED`, `PAYMENT.CAPTURE.REFUNDED`, `PAYMENT.CAPTURE.REVERSED`, `PAYMENT.REFUND.FAILED`, `CUSTOMER.DISPUTE.CREATED`, `CUSTOMER.DISPUTE.UPDATED`, `CUSTOMER.DISPUTE.RESOLVED`.

Steps (sandbox app first; a live app is separate):
1. developer.paypal.com > Apps & Credentials > choose Sandbox or Live > create/select the REST app. Note Client ID and Secret.
2. In that app: Webhooks > Add Webhook. URL from section 1. Tick exactly the 12 events.
3. Save; copy the **Webhook ID** shown for it.
4. Vercel: `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_WEBHOOK_ID`, `PAYPAL_ENVIRONMENT` (`sandbox` or `live`, matching the app), plus `PAYMENT_PROVIDERS`.
5. The store sells in USD because PayPal cannot take AED; the PayPal business account must be able to receive USD.

Duplicates: webhook events are deduplicated on event id; one PayPal order and one capture per payment (`PayPal-Request-Id`); emails use dedupe keys, so a repeat notification cannot create a second order or email.

## 4. SMTP: values the client must provide

| Item | Notes |
|---|---|
| SMTP host, port, security | 465 implicit TLS (`smtps://`) or 587 STARTTLS (`smtp://`) |
| SMTP username and password / API key | Goes only into Vercel `SMTP_URL`, `smtps://USER:PASS@host:465` (URL-encode special characters). Never in git or chat |
| Sender address | e.g. `no-reply@tresbizztech.com` on a domain the client controls |
| Sender display name | `MAIL_FROM="Tresbizz <no-reply@tresbizztech.com>"` (name to be confirmed: legal vs trading name) |
| DNS access for tresbizztech.com | SPF, DKIM, DMARC records the provider asks for; without them mail lands in spam |
| Reply-to / support mailbox | confirm `Sales@tresbizztech.com` is a real, monitored mailbox |
| `ORDER_NOTIFY_EMAIL` | sales notification recipient; defaults to `Sales@tresbizztech.com` |
| `OPS_ALERT_EMAIL` | up to 5 addresses for dead-letter, refund and dispute alerts |

Behaviour: outbox rows are claimed with `FOR UPDATE SKIP LOCKED`; failures retry with backoff (1 min doubling to 6 h); after 8 attempts the row is `dead`, raises an Admin > Exceptions entry and can be re-sent by an administrator. Each message has a `dedupeKey` and the outbox id is the SMTP Message-ID. Provider error text is scrubbed of connection URLs, AUTH payloads and tokens (`src/server/mail/scrub.ts`) before it is stored or logged. If no SMTP is configured, the job delivers nothing and leaves messages pending (nothing is lost).
Verify with `npm run smtp:verify` once credentials exist (it never prints the URL). Test only to a mailbox the company owns.
The scheduled job runner (`.github/workflows/jobs.yml`) only fires from the **default** branch, so email sending needs either that workflow on `main` or another scheduler plus `JOBS_SECRET` and `SITE_URL`. Without a scheduler no email is ever sent.

## 5. UAE VAT findings (official sources)

Sources: [FTA VAT registration service page](https://tax.gov.ae/en/services/vat.registration.aspx); [VATP019 Zero-rating of export of services](https://tax.gov.ae/DataFolder/Files/Pdf/VATP019%20-%20Zero-rating%20certain%20exported%20services.pdf); [FTA E-Commerce VAT Guide (VATGEC1)](https://tax.gov.ae/DataFolder/Files/Pdf/E-Commerce%20-%20VAT%20Guide%20-%20EN%20-%2009%2008%202020.pdf); [FTA Tax invoices (VAT11)](https://tax.gov.ae/Datafolder/Files/Pdf/2023/Knowledge%20Center%20Page/VAT11%20-%20Tax%20invoices%20En.pdf); [MoF Ministerial Decision 244 of 2025](https://mof.gov.ae/wp-content/uploads/2025/09/Ministerial-Decision-No.-244-of-2025-on-the-Implementation-of-the-Electronic-Invoicing-System.pdf); [MoF e-invoicing amendments](https://mof.gov.ae/en/news/ministry-of-finance-announces-targeted-amendments-to-einvoicing-system-decisions/); [FTA e-invoicing page](https://tax.gov.ae/en/content/uae.einvoicing.aspx).

- **Registration:** mandatory when taxable supplies and imports exceed AED 375,000 over the past 12 months or are expected to within 30 days; voluntary from AED 187,500; apply within 30 days of being required (late penalty). Standard rate 5%.
- **Is Tresbizz registered?** Unknown. If it is not, it must not charge VAT or show a TRN. This is the first thing the adviser must settle; the whole tax setup depends on it.
- **Electronic services** are services "automatically delivered over the internet", expressly including "supply and updating of software" (E-Commerce Guide 4.1, Executive Regulation Art. 23(2)). A download link sent by a manually generated email does not stop that. **Open question:** Tresbizz fulfils every order manually (staff select and release keys). Whether a manually released licence key still counts as an automatically delivered electronic service, or is a different supply, is for the adviser.
- **Place of supply of electronic services** is where the service is used and enjoyed (Decree-Law Art. 31(1)-(2)); the guide lists IP address, SIM country, residence, billing address and bank details, with priority to the most precise. If it is outside the UAE, no UAE VAT applies. Billing country alone is therefore not proof.
- **Export of services, zero-rating** (Executive Regulation Art. 31(1)(a)): the recipient has no place of residence in an Implementing State (currently only the UAE counts) and is outside the UAE when the service is performed; a short presence under a month not connected to the supply is disregarded (Art. 31(2)). The supplier must establish these facts and "should only zero-rate where it can ascertain all conditions" (VATP019). Individuals physically in the UAE cannot receive zero-rated supplies. VATP019 covers conditions (1) and (2); the other conditions of Art. 31(1)(a) are not in the documents I could read and need the adviser.
- **Reverse charge** applies when a non-UAE supplier supplies a UAE-registered recipient; it does not apply to a UAE supplier selling domestically.
- **Not assumed:** that every international sale is zero-rated, or that every sale carries 5%.
- **Invoices (VAT11):** full tax invoice: "tax invoice" label, sequential number, issue date, supply date if different, supplier name/address/TRN, recipient name/address (and TRN if registered), description, unit price, quantity, VAT rate, amounts **in AED**, discount, total VAT in AED, and for foreign-currency invoices the **exchange rate and its source** (Central Bank approved rate). Simplified invoice if the buyer is unregistered, or registered and total is AED 10,000 or less. Issue within 14 days of supply. Errors are corrected by credit notes. **Our shop charges in USD**, so a registered Tresbizz needs AED VAT and the exchange rate on its invoice; the current invoice template does not print that (see section 6).
- **E-invoicing (Ministerial Decision 244/2025 as amended by MoF):** pilot and voluntary from 1 July 2026. Revenue of AED 50m or more: appoint an Accredited Service Provider (deadline extended to 30 Oct 2026) and implement by **1 Jan 2027**. Revenue under AED 50m: appoint by **31 Mar 2027**, implement by **1 Jul 2027**. B2C transactions are outside the system (Art. 5(2)), B2B and B2G are inside, and the FTA says this applies regardless of VAT registration. PDF/email invoices are not e-invoices. So if Tresbizz sells to businesses, it must have an ASP by 31 Mar 2027; a shop selling only to consumers is out of scope until the Minister decides otherwise. Everything else (which of Tresbizz's customers are businesses, its revenue band) needs the adviser.

### What the code now does
`TAX_RULES_JSON` rules gained a `treatment` (`src/server/commerce/tax.ts`):
- `taxable` (default): charge `rateBps`.
- `manual_review`: country recognised but **not sold to online**; checkout is refused, and the country is not offered.
- `zero_rated_export`: refused at startup unless `rateBps` is 0 **and** `"adviserConfirmed": true`.
- A country with no rule is not sold to (unchanged). There is still no built-in rate.

Recommended initial value, only if Tresbizz **is** VAT registered and the adviser agrees UAE sales at 5%:
`[{"id":"ae-standard","country":"AE","taxClass":"standard","rateBps":500}]`. Add any other country as `manual_review` or leave it out. Do not add a `zero_rated_export` rule until the adviser has signed off the evidence process (how location and residence are established at checkout, which the shop does not collect today).
If Tresbizz is **not** registered, `TAX_RULES_JSON` must be a 0% rule decided by the adviser and invoices must not say "tax invoice" or show a TRN. The app does not yet have a "not registered" invoice mode.

### Questions for the UAE tax adviser
1. Is Tresbizz VAT-registered (or required to be)? TRN?
2. Is a manually released licence key an electronic service (place of supply: where used) or something else?
3. Which non-UAE customers may be zero-rated, what evidence is kept, and do we need to collect more than billing country?
4. Business customers in the UAE: TRN capture, full vs simplified invoice.
5. USD pricing: which exchange-rate source goes on invoices, and is AED pricing preferable?
6. E-invoicing: revenue band, ASP choice, which customers are B2B.
7. Does the supplier agreement or reseller model change who is the supplier of record?

## 6. Seller identity checklist (do not guess any value)

Entered in Admin > Settings; the code leaves any blank field out and invents nothing.

| Item | Where used | Status |
|---|---|---|
| Registered legal company name (exactly as on the licence) | invoices, footer, emails | needed |
| Trading name, if different | invoice | needed if applicable |
| Trade licence number | invoices, footer (`Registration no.`) | needed |
| Licence issuing authority (e.g. the DED/free zone named on the licence) | invoice/footer | needed; **no field exists yet** (add to the registration line or a schema field once supplied) |
| Registered business address | invoices, footer | needed |
| VAT TRN | invoices (`VAT`) | needed only if registered; certificate copy |
| Corporate TIN (FTA Tax Identification Number; every UAE business needs one per the FTA e-invoicing FAQ) | e-invoicing | needed; **no field exists yet** |
| Official email, phone | invoices, footer, support | needed (phone is currently optional in readiness) |
| Customer-facing refund, privacy and terms texts approved by the company | checkout | needed (legalApproved flag) |

Known gaps in the invoice template, to be built only after the adviser answers: "Tax invoice" title when registered, AED amounts and exchange rate for USD sales, buyer TRN capture, a "not registered" mode.

## 7. Supplier resale agreement

Owned by the Tresbizz business team. The supplier row is created with `agreementConfirmed = false` and only an administrator ticking the attestation in Admin > Suppliers (or the importer's explicit `--confirm-resale-agreement` flag) changes it. This work did not touch it. Status: **pending**, products are not orderable.

## 8. Outstanding from the client before live testing

1. Stripe account: live and test API keys, webhook signing secrets (created after the URL is final), business verification complete.
2. PayPal Business account: sandbox and live app credentials, webhook IDs.
3. SMTP values (section 4) and DNS control of the sending domain.
4. Final production domain (webhook URLs depend on it).
5. Seller documents (section 6) and tax adviser answers (section 5).
6. Written confirmation from an authorised representative that the supplier agreement is signed and uploaded.
7. The authorised email and name for the first admin (`npm run admin:create`, not run yet).
8. Vercel plan decision (Hobby is non-commercial) and a scheduler for the job endpoints.

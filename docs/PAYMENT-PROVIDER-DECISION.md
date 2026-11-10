> **Partly stale (checked 2026-11-10).** Statements below that checkout, refunds, a payment adapter or SMTP do not exist are out of date; current status is in [LAUNCH-ROADMAP.md](LAUNCH-ROADMAP.md). The "who must decide" content still applies.

# Payment provider: requirements and decision paper

> **Update 2026-11-10.** Since this paper was written a Stripe adapter was built (`providers/stripe.ts`, `docs/PAYMENTS-STRIPE.md`), so the
> "PaymentProvider implementation: None" row in section 4 is out of date. The business gate is **unchanged**: no written acceptance from
> Stripe of licence-key resale is on file, no test-mode run has been done, and no live keys may be used until both are. The rest of this
> paper (candidates, questions to ask) still applies, including if Stripe declines.

**Status: NO PROVIDER SELECTED. Nothing in this document is an instruction to integrate one.** The application has a
provider-neutral boundary (`PaymentProvider`, `src/server/commerce/payment.ts`) and a development-only fake
(`providers/fake.ts`, refused when `NODE_ENV=production`). A real provider is built **only after** the business has
chosen one **and** the provider has accepted the business model in writing (see "Gate" below).

## 1. What the code requires of a provider (authoritative: the code)

The boundary the rest of the application depends on, and which must not be replaced by provider-specific logic:

| Requirement | Where it comes from | Notes |
| --- | --- | --- |
| Hosted payment page / redirect (`createCheckout` -> `{ providerPaymentId, redirectUrl }`) | `PaymentProvider.createCheckout` | Card data never touches LicenseHub (PCI scope stays minimal). 3-D Secure / SCA must be performed by the provider's hosted flow; the application has no card-form code. |
| Idempotent payment creation | `CreateCheckoutInput.idempotencyKey`; `Payment.idempotencyKey @unique` | The provider must treat a repeated key as the same request, not a second charge. |
| Currency | `Currency` is any ISO-4217 code; prices are stored per currency (`VariantPrice`). The storefront currently prices in **EUR**. | Provider account must be able to charge and settle EUR. Multi-currency is not required today. |
| Retrieve payment state (`retrievePayment`) | reconciliation / "did the webhook get lost" | Must return `pending / authorized / paid / failed`, the amount and the currency. |
| Signed webhooks (`verifyWebhook`) | `PaymentWebhookEvent` unique `(provider, eventId)` = replay ledger | Signature verified over the **raw body**, constant-time. Events needed: pending, authorized, paid, failed, refunded (cumulative `refundedCents`). Event ids must be stable across redeliveries. Out-of-order delivery must be tolerated (the roadmap requires it). |
| Refund API (`refundPayment({ providerPaymentId, amountCents, idempotencyKey })`) | interface exists | Needs **partial refunds** and an idempotency key. The interface returns only `providerRefundId`; there is **no** `Refund` table yet. |
| Test / sandbox mode with the same code path | production checklist "End-to-end payment test" | Required to test declined card, abandoned checkout, duplicate and out-of-order webhooks, refund, without real money. |

### Gaps in the boundary that a real provider will expose (to design WITH the chosen provider, not before)

1. **Disputes / chargebacks.** `ProviderEventType` has no dispute events and the order/payment state machines have no
   `disputed` state. A real provider will send them; the vocabulary must be extended with the provider's real event shapes.
2. **Per-refund records.** Only a cumulative `refundedCents` event exists. A refund ledger (amount, reason, status
   `pending/succeeded/failed`, provider refund id, actor) must exist before any refund UI is built.
3. **Reconciliation / settlement.** No payout or fee data is stored. Orders, payments and the provider dashboard must agree "to the cent"
   (checklist); that needs the provider's balance/payout reports and, usually, fee fields.
4. **Failure scenarios** the provider must report distinctly: declined, abandoned/expired session, 3DS failed, async methods that confirm later.
5. **3DS policy**: whether challenges are always/dynamically applied is the provider's decision unless the provider lets us force it.

## 2. Candidates (realistic for a UAE-based software-licence reseller selling to EU customers in EUR)

> Source discipline: statements marked **[verified]** were checked against provider pages or news in October 2026;
> everything marked **[ASK]** must be confirmed by the provider in writing. Fees and settlement terms are deliberately **not**
> quoted: they are negotiated per merchant and change; request written quotes.

| | Stripe | Checkout.com | Adyen | Merchant of record (e.g. Paddle, FastSpring) | UAE local acquirers/PSPs (e.g. Network International, PayTabs, Telr) |
| --- | --- | --- | --- | --- | --- |
| Operates for UAE entities | **[verified]** UAE supported since 2021; payout banks limited to Stripe's supported-bank list | **[verified]** holds a UAE Central Bank acquiring licence | **[verified]** active in the UAE since 2020, holds a UAE payments licence | **[ASK]** varies by MoR and entity country | **[ASK]** local entities; EUR acceptance and international cards vary |
| Software licence-key resale | **[ASK]** Stripe's restricted/prohibited lists bar selling "software or other licensed materials without appropriate authorization" **[verified]**; keys are not named. Reseller authorisation per publisher is therefore the gating evidence. Review at activation decides. | **[ASK]** | **[ASK]** onboarding for elevated-dispute categories is selective (secondary sources) | **[ASK]** A merchant of record is itself the legal seller; key resale of *other publishers'* software may be outside what they allow. Paddle's public pages do not state a rule on resold keys **[verified: not found]**; it must be asked. | **[ASK]** |
| EUR and international customers | typically yes **[ASK]** | typically yes **[ASK]** | typically yes **[ASK]** | yes (MoR sells in many currencies) **[ASK]** | **[ASK]** |
| Hosted checkout + 3DS | yes (Checkout / Payment Links) | yes (hosted payments page) | yes (Drop-in / hosted) | yes | **[ASK]** |
| Webhooks, signature, idempotency, partial refunds | standard in all modern providers; confirm event names and refund webhooks **[ASK]** | same | same | MoR handles refunds; the application would mirror their state | **[ASK]** |
| Disputes handling | provider dashboard + API events | same | same | MoR handles disputes (and the liability) | **[ASK]** |
| VAT / OSS | **you** remain responsible (Stripe Tax is optional tooling) | you | you | **MoR collects and remits VAT as the seller of record** (a major simplification, but it changes the commercial and legal model, the invoice issuer, and the existing `TAX_RULES_JSON` design) | you |
| Fit with the existing code | direct fit | direct fit | direct fit | **changes the model**: LicenseHub would no longer be the seller of record; orders, tax, invoices and refunds assumptions all shift. Needs an architecture decision before any code. | direct fit |

### What the evidence does and does not say

* Stripe supports UAE businesses **[verified]** but its prohibited list covers unauthorised resale of licensed software **[verified]**.
  Whether *authorised* key resale is accepted is a per-merchant underwriting decision. **Do not assume acceptance because an API exists.**
* Checkout.com and Adyen both have UAE presence **[verified]**; neither published (in what I could retrieve) digital-goods or
  software-key onboarding criteria. Adyen is described by secondary sources as selective for higher-dispute categories (treat as unverified).
* A merchant of record is the only option that offloads VAT/OSS and most dispute handling, **but** it is a different legal model
  and its acceptance of third-party key resale is unknown.

## 3. Decision procedure (what the client must do)

1. Complete the **business gate** in `docs/PRODUCTION-GATE.md` (entity, trade licence, reseller authorisations, supplier agreements). Providers will ask for exactly this.
2. Contact **at least two** candidates with this exact description: *"UAE-registered company reselling licensed software keys from named publishers (list), supplied by named distributors, to consumers and businesses in the EU and internationally, EUR pricing, instant digital delivery, hosted checkout with 3DS."* Ask the **[ASK]** questions above and the following:
   * Will you onboard this model? In writing, with any conditions (reserve, rolling reserve, volume caps, evidence required).
   * Settlement currency and payout bank requirements for a UAE entity; settlement schedule; fees (all-in quote incl. cross-border/FX, refund, dispute fees).
   * Chargeback/dispute window, representment process, and the evidence format for digital delivery (our `LicenceAccessLog` can supply proof of reveal).
   * Sandbox that exercises declined card, 3DS failure, async methods, duplicate and out-of-order webhooks, partial refund and dispute events.
   * Webhook signature scheme and retry/ordering guarantees; refund idempotency semantics.
3. The business records the choice and attaches the provider's written acceptance to this file.
4. **Only then** implement one class behind `PaymentProvider`, extend the event vocabulary for disputes, add the refund ledger,
   and run the provider-test-mode end-to-end test from `docs/PRODUCTION-COMMERCE-CHECKLIST.md`.

## 4. Gate

| Item | State |
| --- | --- |
| Provider chosen by the business | **No** |
| Provider's written acceptance of the business model | **No** |
| Sandbox credentials available to the project | **No** |
| `PaymentProvider` implementation | **None** (fake only, blocked in production) |

Until all four are "Yes", do not build checkout payment, the refund workflow, or anything that would simulate a payment in production code.

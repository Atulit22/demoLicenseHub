# Payment providers: written acceptance of licence-key resale (open requirement)

Status 2026-12-11: **OPEN for both Stripe and PayPal. Nothing is on file.** This is a business and compliance requirement, not a technical one. No amount of
sandbox or test-mode success resolves it, and the code cannot check it.

## Why it is a gate

LicenseHub sells third-party software licence keys (digital goods, resold under supplier authorisations). Card and wallet providers each publish terms that
restrict or prohibit certain businesses and products, and they decide for themselves whether a given business model is acceptable. A provider that decides
it is not can refuse the account, hold or reserve funds, refund customers from your balance, or close the account, usually without warning, and often when
the first disputes arrive. Customers who paid would then have no payment route, and money may be held.

Do not rely on this document, on memory, or on an assistant's summary for what a provider's rules say. They change. Read the provider's **current** terms
and put the question to the provider.

## What must be obtained, per provider

Each provider decides separately. Acceptance by Stripe says nothing about PayPal, and the reverse. Obtain, from **each** of Stripe and PayPal:

1. **A written statement from the provider** (an email or ticket answer from the account manager, a compliance or risk-review team, or the provider's own
   written onboarding decision that names the business) that **reselling third-party software licence keys** as LicenseHub does is permitted on the account.
2. The statement must **describe the model it covers**: the product types (software licence keys, which publishers or categories), digital delivery
   through the customer account (keys are not emailed), the countries sold to, the currencies, and expected order values and volume.
3. Any **conditions** the provider attaches (reserve or rolling hold, volume or per-transaction limits, required refund and support terms, required
   statement descriptor, required proof of supplier authorisation, enhanced review on disputes), and any **expiry or review date**.
4. The **account identifier** it applies to, and the **date** and **name or role of the person** at the provider who gave it.

If the provider asks for supporting documents (supplier authorisations, terms of sale, refund policy, company registration), those come from the owner's
business decisions B3, B4, B7 and B8 in `docs/LAUNCH-ROADMAP.md`. They must exist first.

## What does NOT count as acceptance

- A successful sandbox or test-mode run (T10, T11). Sandbox accounts do not go through underwriting for your business model.
- Being able to create a live account, pass the identity (KYC) step, receive live API keys, or have a first live payment succeed. Providers review
  businesses after activation and can act later.
- A support chat answer that does not name the business model, or a general statement that "digital goods are supported".
- Acceptance of a different product category, a different legal entity, or a different country than the one being launched.
- Another provider's acceptance.

## Where it is recorded

Keep the written statements with the other launch evidence, outside the repository (they name the account and the people involved). Record in
Admin > Settings or the owner's launch checklist (`docs/PRODUCTION-COMMERCE-CHECKLIST.md`): provider, date, reference, scope, conditions, review date. The
application does not store or check this, so the **owner confirms it by hand** before `COMMERCE_ENABLED=true` with live credentials.

## Re-confirm when

A new product category or publisher is added, a new country or currency is opened, volume rises well past what was described, the legal entity or
bank account changes, the provider changes its terms, or a provider contacts you about disputes, refunds or a review.

## What the system does meanwhile

- Both providers can be switched off independently (remove it from `PAYMENT_PROVIDERS`). Keep a provider that has **not** accepted out of
  `PAYMENT_PROVIDERS` in production; a provider you stop offering keeps working for refunds and webhooks of its old payments if it is listed in
  `PAYMENT_PROVIDERS_RETIRED`.
- Stripe (test mode) and PayPal (sandbox) can be rehearsed with no acceptance, because no real money moves (`docs/PAYMENTS-TEST-RUNS.md`).
- `deploy:check-env` refuses live PayPal in staging and warns about sandbox in production, but cannot know whether acceptance exists.
- Refunds and disputes remain the seller's responsibility with both providers (neither acts as merchant of record): see `docs/REFUNDS.md`.

## Open items

| Provider | Written acceptance | Evidence on file | Owner action |
|---|---|---|---|
| Stripe | not obtained | none | Ask Stripe in writing (items 1 to 4 above); file the answer. |
| PayPal | not obtained | none | Ask PayPal in writing (items 1 to 4 above); file the answer. |

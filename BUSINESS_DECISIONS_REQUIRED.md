> **Superseded 2026-11-10** by [docs/LAUNCH-ROADMAP.md](docs/LAUNCH-ROADMAP.md). Dated 2026-11-07; the code has since gained Stripe, SMTP, support, coupons and more, and the Windows test-teardown hang is worked around. Read as history, except for the dated update below.
>
> **Updated 2026-12-10 — payment provider decided.** The owner decided that LicenseHub offers **both Stripe and PayPal**. PayPal is no longer blocked by a business decision; it is implemented (Orders v2 + JS SDK) behind the shared payment architecture. See [docs/PAYMENTS-PAYPAL.md](docs/PAYMENTS-PAYPAL.md) and roadmap item B1. What remains open for payments is listed in the first row.

# Business decisions required

These are unresolved in the repository evidence, not requests to place credentials in this file or chat. Record the decision, owner, date and supporting evidence securely. Parallel independent technical work can continue after its own approval.

| Decision | Why it matters | Owner / evidence needed |
| --- | --- | --- |
| ~~Payment provider or merchant of record~~ **Decided 2026-12-10: Stripe + PayPal (owner).** Still open: written acceptance of third-party licence resale from **each** provider; production account approval | Each PSP can refuse or freeze a merchant selling third-party keys; refunds, disputes, tax and invoices stay the seller's responsibility with both (neither is a merchant of record). | Owner obtains written acceptance from Stripe and from PayPal and keeps it with the account records. Owner supplies Stripe test-mode and PayPal sandbox credentials through the local environment only (variable names in `.env.example`). Production keys and the go-live switch need the owner's explicit approval. `docs/PAYMENT-PROVIDER-DECISION.md` remains historical. |
| Email provider and sending domain | Verification, reset, invitations and transaction notices need actual delivery; token and outbox paths differ. | Choose provider, domain, verified DNS, credentials and delivery/abuse requirements. |
| Legal seller, entity details and countries | Determines seller identity, consumer obligations, permitted markets and deployment copy. | Owner supplies legal entity, registration, address and contacts; adviser confirms jurisdictions. |
| Tax, B2C/B2B and invoicing | No production rates or invoice rules should be guessed. | Tax adviser supplies classifications, rates, inclusive/exclusive treatment, VAT and invoice/credit-note requirements. |
| Terms, privacy, digital delivery and refund policy | Current consent wording and versions are placeholders. The privacy notice must now name PayPal as a processor alongside Stripe. | Legal adviser approves wording, retention, withdrawal and revealed/defective-key treatment; owner approves support process. |
| Supplier and publisher authorisations | Commercial listings need lawful sourcing. | Owner supplies product/territory authorisations, agreements, provenance, prices and approved content. |
| Hosting, operations and key custody | Scheduler, proxy trust, secrets, backups, access and recovery are environment-dependent. | Owner selects host, incident owners, escrow/rotation and restore responsibilities. |
| Initial product scope | Root roadmap and backlog disagree about guest checkout and discounts; reporting, support and replacements need service-level decisions. | Owner prioritizes launch versus later, and approves success criteria and service levels. |

Do not infer company facts or legal sufficiency solely from historical decision papers. No real credentials or legal policies were supplied or validated in this audit.

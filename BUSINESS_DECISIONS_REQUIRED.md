> **Superseded 2026-11-10** by [docs/LAUNCH-ROADMAP.md](docs/LAUNCH-ROADMAP.md). Dated 2026-11-07; the code has since gained Stripe, SMTP, support, coupons and more, and the Windows test-teardown hang is worked around. Read as history.

# Business decisions required

These are unresolved in the repository evidence, not requests to place credentials in this file or chat. Record the decision, owner, date and supporting evidence securely. Parallel independent technical work can continue after its own approval.

| Decision | Why it matters | Owner / evidence needed |
| --- | --- | --- |
| Payment provider or merchant of record | Provider adapter, refund/dispute behavior, tax and invoice responsibilities depend on the model. | Business selects provider; obtain written acceptance of third-party licence resale and sandbox access. See `docs/PAYMENT-PROVIDER-DECISION.md`; provider claims there are historical and require revalidation. |
| Email provider and sending domain | Verification, reset, invitations and transaction notices need actual delivery; token and outbox paths differ. | Choose provider, domain, verified DNS, credentials and delivery/abuse requirements. |
| Legal seller, entity details and countries | Determines seller identity, consumer obligations, permitted markets and deployment copy. | Owner supplies legal entity, registration, address and contacts; adviser confirms jurisdictions. |
| Tax, B2C/B2B and invoicing | No production rates or invoice rules should be guessed. | Tax adviser supplies classifications, rates, inclusive/exclusive treatment, VAT and invoice/credit-note requirements. |
| Terms, privacy, digital delivery and refund policy | Current consent wording and versions are placeholders. | Legal adviser approves wording, retention, withdrawal and revealed/defective-key treatment; owner approves support process. |
| Supplier and publisher authorisations | Commercial listings need lawful sourcing. | Owner supplies product/territory authorisations, agreements, provenance, prices and approved content. |
| Hosting, operations and key custody | Scheduler, proxy trust, secrets, backups, access and recovery are environment-dependent. | Owner selects host, incident owners, escrow/rotation and restore responsibilities. |
| Initial product scope | Root roadmap and backlog disagree about guest checkout and discounts; reporting, support and replacements need service-level decisions. | Owner prioritizes launch versus later, and approves success criteria and service levels. |

Do not infer current provider selection, company facts or legal sufficiency solely from historical decision papers. No real credentials or legal policies were supplied or validated in this audit.

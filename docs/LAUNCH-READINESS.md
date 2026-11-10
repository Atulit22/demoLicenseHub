# Launch readiness: what is missing before real orders

**Admin > Configuration > "Before real orders are taken"** (and a warning on the dashboard while anything required is open) lists what is still missing, in plain words, with
where each thing is set. It is a **checklist of presence only**:

* it never supplies company details, legal wording, tax rates, credentials or supplier authorisations, and never shows a secret's value;
* it does **not** switch ordering on or off. `COMMERCE_ENABLED` remains a deployment decision, and the application itself enforces only the requirements in
  `src/server/commerce/config.ts` (database, site address, payment provider and secrets, encryption key, tax rules). The other lines are things the business must settle
  before taking real money, but the application will not stop an order because of them: **decide who checks this list before the switch is flipped**.

| Check | Ready when | Set in | Who supplies it |
|---|---|---|---|
| Database | configured and reachable | environment | operator |
| Public site address over HTTPS | `NEXT_PUBLIC_SITE_URL` set and cookies secure | environment | operator |
| Payment provider | Stripe with **live** keys (test keys or the dev fake show as *Check*: fine to rehearse, not for real money) | environment | owner (account) |
| Payment webhook secret | `PAYMENT_WEBHOOK_SECRET` set | environment | operator |
| Licence key encryption | `ENCRYPTION_KEY` is 32 bytes, base64 | environment | operator |
| Tax rules | `TAX_RULES_JSON` is a list. **The check cannot tell whether the rates are right** | environment | **owner / accountant** |
| Seller details | legal name, address and support email set | Admin > Settings | **owner** |
| Approved terms of sale and withdrawal notice | `legalTextsApproved()` is true (`src/lib/legal.ts`) | source file | **owner / counsel** |
| Email delivery | SMTP configured | environment | operator |
| Background jobs scheduler | `JOBS_SECRET` (32+ chars) set | environment + the host's scheduler (docs/JOBS.md) | operator |
| Operator alert email (advice) | `OPS_ALERT_EMAIL` set | environment | operator |

A *Ready* line means the setting is present, not that the real thing works: send a test email, run a Stripe test-mode order, confirm a job has run (Admin > Jobs), and have
the tax rates and legal text reviewed by whoever is accountable for them.

## Where customers see seller details and policies

* The storefront footer shows the seller block from Admin > Settings (fields left empty are omitted, nothing is invented) and the support email/phone.
* `/terms` shows the approved Terms of Sale, or says plainly that they have not been published while `LEGAL.termsOfSale` is empty.
* The checkout consent text and its version come from `src/lib/legal.ts`; while the versions start with `placeholder` the readiness list shows *Missing*.
* `/help` explains orders, showing a licence key, invoices, reporting a key that does not work, and where to open a support request. It states no policy.

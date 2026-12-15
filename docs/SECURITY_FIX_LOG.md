# Security fix log (2026-12-15)

Honest summary: the audit found one real payment-security gap and one hardening gap. The rest of the checklist was already implemented and verified (see SECURITY_AUDIT.md).

| # | Finding | Fix | Status |
|---|---|---|---|
| 1 | **PayPal merchant/account verification was missing.** The code trusted any order PayPal returned for a stored order id and never checked who the payee was. An order payable to another merchant could in principle be treated as a payment received | New optional `PAYPAL_MERCHANT_ID`. When set, `orderState` refuses any order whose `payee.merchant_id` differs (`PaymentProviderError payee_mismatch`) at every place PayPal state is read: capture result, retrieve, webhook-triggered capture, reconciliation and stale-payment settlement. The id is validated at startup (10-20 upper-case letters and digits) and is part of the provider cache key. A payee that PayPal omits is not treated as a mismatch, because I could not confirm PayPal's real payload without credentials | IMPLEMENTED, NOT VERIFIED against PayPal (unit-tested with a stub). Set `PAYPAL_MERCHANT_ID` before live and confirm in the sandbox run |
| 2 | Mail-provider error text was stored on the outbox row and logged verbatim and could carry a connection URL, AUTH payload or token | `src/server/mail/scrub.ts` removes URLs with credentials, `AUTH ...` payloads, `Bearer`/`Basic` tokens and `password=`-style pairs before storage (`emailOutbox.ts markFailed`) | COMPLETED AND VERIFIED (unit tests) |
| 3 | Tax rules could not express "not sold online" or an unconfirmed zero rate (previous task, commit 8e76972) | `treatment` field: `manual_review` refuses checkout, `zero_rated_export` is rejected unless the adviser's confirmation is recorded | COMPLETED AND VERIFIED (unit + integration) |
| 4 | `npm run typecheck` and `next build` failed on stale generated `.next/dev/types` left by a dev server | Not a source defect. Deleted the generated, git-ignored `.next/dev`; both now pass. Anyone who runs `next dev` and then builds in the same folder will see it again; delete `.next/dev` first | COMPLETED AND VERIFIED |

## Files modified (this task)
`src/server/commerce/providers/paypal.ts`, `src/server/commerce/providers/paypal.test.ts`, `src/server/commerce/providers/index.ts`, `src/server/commerce/config.ts`, `.env.example`, plus the six documents in `docs/`. Earlier in the session: `tax.ts`, `tax.test.ts`, `handlers.ts`, `mail/scrub.ts`, `mail/scrub.test.ts`, `emailOutbox.ts`, `docs/PRELAUNCH-INTEGRATION.md`.

## Dependencies changed
None.

## Not changed on purpose
MFA, sessions, RBAC, rate limiting, webhook pipelines, Stripe adapter, database and migrations were left as they were. No test was disabled. No production or Neon data was touched, nothing was deployed or pushed, `COMMERCE_ENABLED` is unchanged.

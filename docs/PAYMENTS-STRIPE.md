# Going live: payments (Stripe) and email (SMTP)

Both integrations are built and tested against stubs and real PostgreSQL. Neither moves money or sends mail until you configure it.
Decided 2026-12-10: LicenseHub offers **Stripe and PayPal** side by side (`PAYMENT_PROVIDERS=stripe,paypal`). Both sit behind the same
`PaymentProvider` interface (`src/server/commerce/payment.ts`); PayPal is in `PAYMENTS-PAYPAL.md`. Stripe's behaviour is unchanged. Additions that apply to
Stripe too: the payment intent id is stored as `Payment.providerTransactionId`, refunds go to the provider recorded on each payment, and the hourly
`reconcilePayments` job cross-checks Stripe payments (`PAYMENTS-RECONCILIATION.md`). Stripe settings work as before when `PAYMENT_PROVIDERS` is empty and
`PAYMENT_PROVIDER=stripe`. **Behaviour change (2026-12-11):** a paid Stripe checkout no longer delivers a licence by itself. Fulfilment is always manual
(`docs/CHECKOUT.md`; there is no automatic mode): the order is paid and its keys stay held until staff select the key(s) and approve it.

## 1. Stripe

What the code does (`src/server/commerce/providers/stripe.ts`):

- **Hosted Stripe Checkout**. Card details and 3-D Secure stay on Stripe; LicenseHub never sees a card.
- The amount is always the order's stored server-side total. Every API write carries an idempotency key (payment and refund), so retries never charge or refund twice.
- Webhooks are verified (HMAC-SHA256 over the raw body, 5-minute replay window) before anything is read, and every event id is processed once.
- Events used: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`,
  `checkout.session.expired`, `refund.created`, `refund.updated`, `refund.failed`, and, for refunds and disputes LicenseHub did not make,
  `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`, `charge.dispute.funds_withdrawn`, `charge.dispute.funds_reinstated`
  (twelve in all; see "Refunds and disputes made outside LicenseHub"). Anything else is acknowledged and ignored.
- A paid event fulfils the order straight away (keys assigned, invoice numbered, "licence ready" email queued).
- **Leaving the Stripe page closes it.** The cancel link returns the customer to the checkout with their basket restored; LicenseHub then
  expires that Checkout Session at Stripe (`POST /v1/checkout/sessions/{id}/expire`), so the abandoned page cannot be paid on top of a new
  order. Stripe's `checkout.session.expired` event then fails the old order and returns its keys at once. If Stripe cannot be reached the
  basket is still restored and the session simply runs out (logged as `payment.checkout_expire_failed`).
- **Session lifetime.** The Stripe page stays open `PAYMENT_HOLD_MINUTES` + 1 minute (Stripe counts its 30-minute minimum from session
  creation, so exactly 30 could be refused); the keys are held `PAYMENT_HOLD_MINUTES` + 3 minutes, so the hold always outlives the page.

What you need to do:

1. A Stripe account for the selling entity, with **written confirmation from Stripe that it accepts licence-key resale** for your catalogue.
2. In the Stripe dashboard: Developers > API keys. Copy the **secret key** (`sk_test_...` first, `sk_live_...` later). A restricted key
   (`rk_...`) with write access to Checkout Sessions and Refunds, read access to Checkout Sessions, also works.
3. Developers > Webhooks > Add endpoint: `https://<your-site>/api/payments/webhook/stripe`, with the twelve events above. Copy its
   **signing secret** (`whsec_...`).
4. Environment (never in git):
   ```
   PAYMENT_PROVIDER=stripe
   PAYMENT_SECRET_KEY=sk_test_...
   PAYMENT_WEBHOOK_SECRET=whsec_...
   PAYMENT_HOLD_MINUTES=30        # 30 to 120 (enforced); the Stripe page stays open this long + 1 min, keys are held + 3 min
   ```
5. Admin > Configuration must show **Stripe, test mode**. Run the test-mode checklist below, then swap in live keys.

Test-mode checklist (use Stripe's test cards): successful card; declined card (`4000 0000 0000 0002`); 3-D Secure card (`4000 0027 6000 3184`);
abandon the page and let the session expire (order fails, key returns to stock); a full and a partial refund from Admin > Orders; a refund
request approved from Admin > Support; resend a webhook from the Stripe dashboard (must be reported as a duplicate, nothing changes).
The step-by-step local version of this checklist is the next section.

### Local Stripe test-mode run (disposable database)

Not done yet: it needs a Stripe account (test mode works before the account is activated, and needs no approval of the business model).
Nothing below uses live keys or moves real money. Your everyday `.dev-db` and `.env.local` are not modified, except that `db:fixtures`
**appends** settings that `.env.local` lacks (for example `TAX_RULES_JSON`); it never changes an existing line.

**Never paste a key into chat, an issue, a commit or a document.** Keys go only into the git-ignored file of step 3.

1. **Disposable database** (PowerShell, its own terminal; leave it running):
   ```powershell
   $env:DEV_DB_DIR=".dev-db-stripe"; $env:DEV_DB_PORT="54339"; npm run db:dev
   ```
   Then, in another terminal, add the synthetic customer, administrator and 10 `FIXTURE` licence keys to it:
   ```powershell
   $env:DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54339/licensehub_dev"; npm run db:fixtures
   ```
   To discard it afterwards: stop the first terminal (Ctrl+C) and delete the `.dev-db-stripe` folder.
2. **Stripe CLI** (forwards webhooks to your machine; no public URL needed): install it, run `stripe login`, then
   ```powershell
   stripe listen --forward-to localhost:3000/api/payments/webhook/stripe --events checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed,checkout.session.expired,refund.created,refund.updated,refund.failed,charge.dispute.created,charge.dispute.updated,charge.dispute.closed,charge.dispute.funds_withdrawn,charge.dispute.funds_reinstated
   ```
   It prints a `whsec_...` signing secret; leave it running. (Use the port your dev server listens on; it must match `NEXT_PUBLIC_SITE_URL`.)
3. **Create `.env.development.local`** in `licensehub-demo/` (git-ignored by `.env.*`; Next.js gives it priority over `.env.local` in
   `npm run dev`, so deleting it restores the fake provider). Type the keys in yourself:
   ```
   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54339/licensehub_dev
   PAYMENT_PROVIDER=stripe
   PAYMENT_SECRET_KEY=sk_test_...        # Dashboard (Test mode) > Developers > API keys > Secret key. Must start sk_test_ (or rk_test_)
   PAYMENT_WEBHOOK_SECRET=whsec_...      # the one `stripe listen` printed (a Dashboard endpoint has a different one)
   ```
   Restart `npm run dev`. **Admin > Configuration must say Stripe, test mode** before you continue; if it says live mode, stop.
4. **Run the scenarios** as `fixture-customer@example.test` (password in `scripts/dev-fixtures.ts`), buying "Fixture Office Suite".
   Watch the `stripe listen` terminal: each event should be answered `200` (a `404 unknown_payment` for a session LicenseHub never
   created is expected only for `stripe trigger` events, so use real checkouts, not `stripe trigger`).

   | # | Do | Expect |
   |---|---|---|
   | 1 | Pay with `4242 4242 4242 4242` | Order paid + fulfilled; one invoice; the key reveals under Account > Orders; "licence ready" mail at `/api/dev/outbox` (no SMTP set) |
   | 2 | Card `4000 0000 0000 0002` (declined) | Stripe shows the decline on its page; nothing changes in LicenseHub; the customer can try another card on the same page |
   | 3 | Card `4000 0027 6000 3184` (3-D Secure): complete, then on a second order fail the challenge | Complete = as #1. Failed challenge = like #2 |
   | 4 | Click the back/cancel link on the Stripe page | Basket restored; `checkout.session.expired` arrives within seconds; old order `failed`, its key `available` again; reopening the old Stripe URL shows it expired |
   | 5 | Start a checkout, then `stripe checkout sessions expire <cs_test_...>` (or wait 31 minutes) | Order `failed`, key back in stock |
   | 6 | `stripe events resend <evt_id of #1's checkout.session.completed>` | Answer `{"outcome":"duplicate"}`; still one assignment, one invoice, one payment |
   | 7 | Delayed/lost webhook: stop `stripe listen`, pay an order, wait > hold + 13 min, call the job (below) | `settleStalePayments` asks Stripe and settles the order as paid + fulfilled; restart `stripe listen`, resend the event: answered `ignored` (already paid), still one assignment |
   | 8 | Admin > Orders: full refund of one order, partial refund of another (needs `REFUND_REVEALED_KEYS` policy if the key was revealed) | Refund ledger `succeeded` after `refund.updated`; resending that event changes nothing |
   | 9 | Refund an order in the Stripe Dashboard instead | Provider case + refund hold in Admin > Exceptions (detection only; see below) |
   | 10 | Disputes: test cards listed under "Stripe test-mode verification" below | Case, deadline and hold |

   Jobs for #7 need `JOBS_SECRET` (32+ characters) in `.env.development.local`, then
   `curl.exe -X POST -H "Authorization: Bearer <secret>" http://localhost:3000/api/internal/jobs/settleStalePayments`.
5. **Duplicate checks** after the run (any SQL client against port 54339; every query must return no rows):
   ```sql
   -- an order line holding more keys than it bought
   SELECT oi.id FROM "OrderItem" oi JOIN "LicenceAssignment" la ON la."orderItemId" = oi.id WHERE la."revokedAt" IS NULL GROUP BY oi.id, oi.quantity HAVING count(*) > oi.quantity;
   -- an order with more than one paid payment
   SELECT "orderId" FROM "Payment" WHERE status IN ('paid','partially_refunded','refunded') GROUP BY "orderId" HAVING count(*) > 1;
   -- an event applied twice (the unique index makes this impossible; checked anyway)
   SELECT provider, "eventId" FROM "PaymentWebhookEvent" GROUP BY 1, 2 HAVING count(*) > 1;
   ```
   In the Stripe Dashboard (test mode) > Payments, each order number appears at most once as succeeded.
6. Write down for each row: pass/fail, the event types and order Stripe delivered, and anything unexpected. Then delete
   `.env.development.local` and, if you like, the `.dev-db-stripe` folder. Roll the test secret key in the Dashboard if it was ever exposed.

**Detected but not reconciled:** refunds made outside LicenseHub and **disputes / chargebacks** are now detected, shown to operators and make LicenseHub refuse
refunds for the payment (next section). They are **not** booked in the refund ledger, **not** reflected in order or payment status, and **do not** change licences:
those need an owner-approved policy. You still respond to disputes in the Stripe Dashboard (the order history and licence reveal log are your evidence).
**Payout reconciliation** is not built either (use Stripe's reports alongside Admin > Reports CSV).

### Webhook endpoint settings that matter

- Create the destination with the **snapshot** payload (the adapter reads full Checkout Session and Refund objects from `data.object`, not thin events).
- The shape of an event is fixed by the API version of the account/destination when the event occurs, not by the `Stripe-Version` header LicenseHub sends on its own calls. Choose the destination's version deliberately and re-run the test-mode checklist if it changes.
- Stripe may deliver events more than once and out of order (handled: every event id is applied once; impossible state moves are ignored). Live-mode deliveries are retried for up to three days; **sandbox/test deliveries are retried only three times over a few hours**, so in test mode do not count on a later retry to rescue an event. A single event can be re-sent from the Dashboard (up to 15 days) or with `stripe events resend` (up to 30 days).

### A payment with no provider reference

LicenseHub stores the Checkout Session id (`cs_...`) after Stripe creates the session. If that step fails or the outcome is unknown, the payment has **no provider reference**. What is and is **not** automatic:

| Situation | What LicenseHub does | Automatic recovery? |
|---|---|---|
| Session created, storing its id fails (database error, id already on another payment) | Answers 502 (no redirect), keeps the payment pending, raises critical `payment_reference_unsaved`. | **Only if a signed Stripe event for the session later arrives** and carries the payment attempt id (see below). Otherwise none. |
| Stripe did not answer in time or returned 5xx when creating the session | Closes the payment and order, no redirect, raises warning `payment_start_unknown`. | Only the same signed-event path, if a session exists and is paid: it is then handled as a **late capture** (a refund is *requested*, see below). |
| A signed event arrives for a session no payment holds | Answers 404 (Stripe retries); for a **paid** event raises critical `payment_unmatched` (once per session). | The exception closes itself if a payment holds that reference later. |
| A payment is older than its hold and still has no reference | The `settleStalePayments` job raises critical `payment_reference_missing` (once per payment); after 24 hours it closes the payment with a critical `payment_stale`. | **None.** LicenseHub cannot ask Stripe about a session it holds no reference to. The job only makes it visible. |

The recovery path relies on webhooks: checkouts created by this version put the payment attempt id (`paymentId`) and `orderId` in the Checkout Session metadata, and the verified `checkout.session.*` event returns them. LicenseHub attaches the session to that payment only after proving the attempt exists, belongs to Stripe and to that order, and that amount and currency match; it never replaces a stored reference and never attaches one session to two payments. It does **not** guess from the order id alone.

**Finding and reconciling the session (operator procedure).** Start from the exception (Admin > Exceptions): note the order number, payment id, amount, currency and start time.

1. In the Stripe Dashboard, in the **same mode** (test or live) as the key, look for a payment of that amount around the start time (filter by date and amount, or by the customer's email). Open the candidate: the Checkout Session's line item is named `LicenseHub order <order number>` and its metadata holds `orderId`, `orderNumber` and, on sessions created by this version, `paymentId`.
   - Programmatic lookup: Stripe's *List Checkout Sessions* endpoint has **no metadata filter** (it filters by `created`, `status`, `customer`, `customer_details`, `payment_intent`, `payment_link`, `subscription`). A script has to list by a `created` window and read `metadata` from each result itself. Do not build a procedure on a metadata or reference filter.
2. **No paid session found:** nothing was charged. Resolve the exception with that note.
3. **A paid session exists and its metadata `paymentId` equals the exception's payment id:** re-send its `checkout.session.completed` event to this endpoint (Dashboard: the event, then Resend; or `stripe events resend <event_id> --webhook-endpoint=<endpoint_id>`). LicenseHub attaches the reference and settles the payment: an open order is paid and fulfilled; a closed/failed one becomes a late capture (see below). Confirm the exception closed.
4. **A paid session exists without a matching `paymentId` (created before this change, or metadata missing):** there is **no automatic recovery and no admin tool to attach it**. Decide by hand. If the order should not stand, refund the payment in Stripe and ask the customer to order again. A refund made in the Dashboard is raised as a provider case **only if** its checkout can be proven to be one of this application's payments (a payment that holds no stored reference cannot be, so it is not seen): record it in the exception's resolution note and reconcile with Admin > Reports. Sessions created before this version exist only where Stripe was already used; if live keys were never used, this concerns test data only.
5. Resolve the exception with a note of what was found and done.

**Late capture: "refund requested" is not "refunded".** When money arrives for an order that already failed or was cancelled, LicenseHub records it, **requests** a full refund and raises `late_capture`. The refund is complete only when Stripe confirms it (a succeeded refund, or the `refund.updated`/`refund.created` event with status `succeeded`); until then the payment stays `paid`, `late_capture` stays open and the customer's email says a refund is being arranged, not that it happened. If Stripe refuses the refund, accepts it and later reports it **failed** (a verified `refund.failed` event), or does not answer, a separate critical `late_capture_refund_failed` is raised, and the customer is **not** refunded as far as LicenseHub knows. Both exceptions close by themselves when Stripe's confirmation arrives.

**Unknown outcome (timeout or provider error): check Stripe first.** The refund may already exist.
1. Open the payment at Stripe and read its Refunds. If a refund for the full amount exists (any state except failed or canceled), **do not refund again by hand**.
2. Then use **Retry on the refund** (order page, refunds panel), not a manual refund. It sends the same refund id as Stripe's idempotency key, and, because Stripe keeps idempotency keys only for at least 24 hours and may treat the same key as a new request afterwards, the Stripe adapter first looks for a refund Stripe already holds for that id (it carries it in the refund's metadata; the latest 100 refunds of the payment are searched) and records that one instead of creating another. If it finds none, it creates the refund.
3. Do not refund by hand in the Stripe Dashboard unless Retry is impossible: LicenseHub will flag it as a provider case and hold refunds for the payment (see the next section), but it is **not booked in the ledger**, so the refund would stay unresolved there, and new refunds on the payment stay blocked while an unknown outcome is open. If you must, say so in the exception's resolution note.

**A paid event that was rejected, or is not yet settled.** `payment_unmatched` (a paid session nobody holds) closes only after the paid event has actually been applied to a payment, not merely when a payment holds the reference. A signed paid event that is rejected (for example the amount differs from the payment) leaves the order unpaid and raises a critical `payment_event_rejected`; check the payment at Stripe and reconcile it by hand.

### Refunds and disputes made outside LicenseHub

**Scope of this feature: detection, operator visibility and a refund hold. It is not financial reconciliation.** When Stripe reports a refund LicenseHub did not make
(Stripe Dashboard, another integration) or a dispute (inquiry or chargeback), LicenseHub records a **provider case**, raises a critical exception, optionally emails
operators, and refuses to create or send refunds for that payment until an administrator releases the hold. It does **not**: revoke or restock any licence, change an
order or payment to `refunded`/`disputed`, write a refund-ledger row for money it did not move, tell the customer anything, respond to a dispute, or move money.
Those need an owner-approved policy (see "Decisions still needed").

**How an event is handled** (`src/server/repositories/providerCases.ts`):

1. The signature is verified first (unchanged). A `refund.*` event for a refund that carries LicenseHub's own `checkout_session` metadata takes the existing ledger
   path. Any other `refund.*` event, and every `charge.dispute.*` event, becomes a *notice*: only the Stripe object id (`re_...` / `du_...`) is taken from the event body.
2. LicenseHub reads that object back from Stripe's API (`GET /v1/refunds/{id}` or `/v1/disputes/{id}`; if it has no `payment_intent`, `GET /v1/charges/{id}`), then lists
   Checkout Sessions with `payment_intent=...` (all pages; at most five pages of 100). What is recorded is Stripe's **current** answer, so duplicated, delayed or
   out-of-order events converge on the truth. Stripe does not guarantee event order and says to retrieve the object when order matters.
3. The checkout id is looked up among LicenseHub's own payments. A payment is accepted only when the checkout names that payment intent, the checkout's amount and
   currency equal the payment's, the refund/dispute currency matches, and a refund is not larger than the payment. Metadata is never used as the pointer.
4. Outcomes: nothing found at Stripe for this account and mode, or no checkout of ours (another application on a shared Stripe account, a payment not made through
   Checkout) = **acknowledged and ignored**; one verified payment = **case with hold**; inconsistent or ambiguous = **unresolved case, no payment attached, no hold**
   (nothing is guessed). A refund LicenseHub already has in its ledger (by Stripe's refund id, or by its own id with the same amount and currency) is **silent**: normal
   LicenseHub refunds raise no alert.
5. A refund that **failed or was cancelled** and was never recorded moved no money and is ignored. If a case exists, its status is updated, never closed.

**Classifications.** `external_refund` (verified payment, nothing in the ledger can explain it); `unresolved_refund` (verified payment, but a LicenseHub refund is in
flight without a Stripe id, or the objects are inconsistent: it may be ours, or not, and LicenseHub will not claim either); `dispute`; `unresolved_dispute`.

**The hold.** While a case is open and holds a payment: a new refund request is refused (`payment_on_hold`, HTTP 409), and so is every send to Stripe of an existing
refund (a first send of a `requested` refund, a Retry of a `failed` one, including an unknown outcome). A refund that is already `processing` or `succeeded` is untouched
and still completes when Stripe confirms it. The idempotency rule and the unknown-outcome rule still apply after release. A refund recorded just before a hold lands
stays `requested` (nothing was sent) and can be sent with Retry after release.

**Updates, duplicates, ordering.** One case per Stripe object; later events update status, amount and the evidence deadline, but **never close the case or release the
hold**, not even a `won` dispute. Only an administrator resolves a case. If the provider's status then **changes** (for example a late loss), the case **reopens**, the hold
returns, and it is alerted again; announcing the same status again does not reopen it. An exception and an email are created once per (case, provider status), not per event.

**Operator procedure.** Admin > Exceptions > *Provider cases* (permission `payments:read` to see, `refunds:process` to release; also `GET /api/admin/provider-cases`):

1. Open the payment at Stripe (same mode). Compare every refund and any dispute there with the order's refund ledger (Admin > Orders). The case shows what the ledger
   held when it was detected (`ledgerSucceededCents`, `ledgerCommittedCents`).
2. Disputes: respond in the Stripe Dashboard before the deadline shown. LicenseHub neither responds nor tracks the outcome beyond the status Stripe reports. While a
   dispute is open Stripe itself does not allow a refund outside the dispute process.
3. Decide what the business does about the order and licences (today: by hand, outside this feature).
4. **Release hold** with a reason saying what you checked. This is audited (`provider_case.release`), resolves the case and its exceptions, and changes nothing else.

**Refunding in Stripe by hand while the ledger cannot reconcile it.** A refund made in the Dashboard is *detected* but not *booked*: the payment stays `paid`, the
order stays as it was, and the refundable amount LicenseHub shows is too high by that refund. LicenseHub's own next refund would then be refused by Stripe if it exceeds
what Stripe still holds. Until reconciliation exists, prefer refunding from Admin > Orders; if you must refund in Stripe, note it in the case's release reason.

**Other signals.** `provider_activity_lookup_failed` (warning): Stripe could not be read back (timeout, 5xx, permission, too many results). The event was answered `503` so
Stripe retries it (live mode up to three days; test mode three times over a few hours). If this stays open, look at the payment at Stripe by hand and check the key's
permissions. `provider_mode_mismatch` (warning): an event from the other mode than the API key; the webhook endpoint and the key must belong to the same mode.

**Required configuration.**
- Webhook endpoint subscribed to the twelve events, **snapshot** payload. The event's shape is fixed by the destination's API version; LicenseHub reads only the object id
  from the body and then reads the object with its own pinned API version (`2024-06-20`, `stripe.ts`).
- The API key must be able to **read** refunds, disputes, charges and Checkout Sessions in addition to creating Checkout Sessions and refunds. For a restricted key
  (`rk_...`), confirm these permissions in the Dashboard (the permission names were not verified in this phase). A key without them makes every notice fail with `503`.
- `OPS_ALERT_EMAIL`: up to five operator addresses, comma separated. **Empty means nobody is emailed**; the case, hold and exception still exist and Admin > Exceptions shows
  a warning. It needs working email delivery (`SMTP_URL`). Admin > Configuration shows `operatorAlerts` (configured / not configured / invalid). "Queued" is not "delivered":
  each case shows its message as queued, handed to the mail provider, or **failed** (the outbox gave up after its retries; see `docs/JOBS.md`, `sendEmails`).

**Deployment and rollback.** One additive migration, `20261117000000_provider_cases` (a table, an enum, two CHECK constraints; no existing row is touched, nothing is
backfilled). Order: run `npm run db:migrate` **before** deploying this version and **before** subscribing the endpoint to the new events. Mixed versions are safe: an
older instance acknowledges the new events and ignores them (as before), so it simply does not hold refunds; do not rely on the hold until every instance runs this
version. Rollback: deploy the previous version first, then (only if you accept losing every case and hold) `DROP TABLE "ProviderCase"; DROP TYPE "ProviderCaseStatus";`.
Payments created before this feature work the same: a payment can only be matched if LicenseHub stored Stripe's checkout id for it; none is guessed.

**Limitations.** Payments with no stored checkout reference, or not made through Checkout, cannot be matched and are ignored (their own exceptions exist). Unmatched
disputes are **not** recorded (a shared account's other applications would flood the queue): if this Stripe account is only LicenseHub's, keep Stripe's own dispute emails
on. Two reads racing for one object can leave the older status until the next event. A hold blocks the retry that would resolve an unknown outcome until it is released.

**Decisions still needed from the owner.** Whether an external refund or a lost dispute should withdraw licence access (and, for a key the customer already saw, under
which policy); how a partial external refund maps to order lines; whether to book external refunds in the ledger (and what the order and payment states are called,
including `disputed`); whether open *inquiries* should hold refunds (Stripe allows a full refund to resolve one); who reviews provider cases and how fast; who answers
disputes; whether customers are told. None of these is implemented.

**Stripe test-mode verification (not yet done; the automated tests stub Stripe).** In a sandbox with this endpoint registered: (1) pay with `4242 4242 4242 4242`, then
refund fully and partially in the Dashboard; record which of `refund.created`/`refund.updated`/`charge.refunded` arrive and their order, and confirm one case per refund
and that a refund made from Admin > Orders raises none; (2) pay with `4061219946393810` (asynchronous fraudulent dispute) and `4000000000002685` (not received): confirm
the case, deadline and hold; (3) `4000000000001976` (inquiry) then `escalate_inquiry_evidence`, and `4000000404000079` (multiple disputes); (4) respond with
`winning_evidence` / `losing_evidence` and confirm the case updates but stays open until released and reopens on a later status change; (5) `4000008400000795`
(partially refunded dispute); (6) resend an event with `stripe events resend` and from the Dashboard (duplicates change nothing); (7) revoke the key's read permission and
confirm `503` plus `provider_activity_lookup_failed`; (8) send a test-mode event to a live-mode deployment and confirm `provider_mode_mismatch`; (9) with `OPS_ALERT_EMAIL`
set and real SMTP, confirm delivery to a real inbox. Sandbox deliveries are retried only three times, so do not rely on a later retry.

## 2. Email (SMTP)

`src/server/mail/smtp.ts` sends both the transactional outbox (order, support, refund emails, retried with backoff by the `sendEmails` job)
and the token emails (verify email, password reset, admin invitation). Any provider with SMTP works: Amazon SES, Postmark, Resend, SendGrid, Mailgun.

1. Choose the provider and verify your sending domain with it (SPF, DKIM and DMARC DNS records).
2. Environment:
   ```
   SMTP_URL=smtps://USER:PASSWORD@smtp.provider.com:465
   MAIL_FROM="LicenseHub <no-reply@your-domain>"
   ```
3. Admin > Configuration must show **SMTP (real delivery)**. Register a test account and confirm the verification email arrives.
4. Schedule the jobs (docs/JOBS.md), at least `sendEmails` (every 5 minutes), `releaseExpiredReservations` and `settleStalePayments` (every 10 minutes), at the minutes in docs/JOBS.md: `POST /api/internal/jobs/sendEmails` (and so on) with `Authorization: Bearer $JOBS_SECRET`. Names are case-sensitive.

## 3. Also required before taking real orders

- `TAX_RULES_JSON` from your tax adviser, `ENCRYPTION_KEY` (32 random bytes, base64; back it up separately from the database: without it,
  stored licence keys cannot be decrypted), `COMMERCE_ENABLED=true`.
- Admin > Business settings: legal name, address, VAT/registration numbers, support email (printed on invoices; nothing is pre-filled).
- Approved Terms of Sale / privacy / refund text (`src/lib/legal.ts` holds placeholders).
- `/api/health` wired to your uptime monitor; database backups as in `docs/OPERATIONS.md`.

## 4. Staging webhook (a deployed test-mode site)

For a staging site reachable over HTTPS (still **test-mode keys only**): Stripe Dashboard, Test mode, Developers > Webhooks (Workbench >
Event destinations) > Add destination: events from **your account**, payload style **snapshot**, the twelve events listed in section 1,
endpoint `https://<staging-host>/api/payments/webhook/stripe`. Note the API version you chose. Put that destination's `whsec_...` into the
staging host's secret store as `PAYMENT_WEBHOOK_SECRET` (not the `stripe listen` one), with `PAYMENT_SECRET_KEY=sk_test_...`, then re-run
the table in "Local Stripe test-mode run". Use a staging database that holds only test data and `FIXTURE` keys.

## 5. Production blockers (status 2026-11-10)

Code is ready for a test-mode run; it has **not** been run against a real Stripe account. Before live keys:

| Blocker | Owner | State |
|---|---|---|
| Stripe's **written** confirmation that it accepts this business: resale of third-party software licence keys (named publishers, authorised distributors), a UAE entity selling to EU customers in EUR. Ask also about reserves, payout bank, dispute expectations for digital goods. Do not infer acceptance from a working test account: test mode involves no review. | Owner | Not obtained |
| Publisher / distributor resale authorisations (Stripe will ask for them) | Owner | Not supplied |
| Local or staging test-mode run of the whole table above, results recorded | Owner + developer | Not done |
| Dispute and external-refund policy (licence withdrawal, ledger booking, customer communication) | Owner | Not decided (section 1) |
| Payout / fee reconciliation | Developer, after the above | Not built |
| Tax rules, legal texts, business settings, SMTP, scheduled jobs (section 3, docs/JOBS.md) | Owner / advisers | Open |
| Live keys stored only in the production host's secret store; restricted key (`rk_live_`) with the permissions in section 1 | Owner | Not started |

If Stripe declines the business, nothing outside `src/server/commerce/providers/` needs to change for another card acquirer (Checkout.com,
Adyen, a UAE PSP): a new file implementing `PaymentProvider` (hosted checkout, signed webhooks over the raw body, idempotent refunds,
read-back of refunds/disputes, optionally `expireCheckout`), registered in `providers/index.ts`, plus its own test-mode run. A **merchant of
record** (Paddle, FastSpring, ...) is different: it becomes the legal seller, so tax (`TAX_RULES_JSON`), invoices, refunds and disputes would
move to it. That is an architecture and business decision, not an adapter (see `PAYMENT-PROVIDER-DECISION.md`).

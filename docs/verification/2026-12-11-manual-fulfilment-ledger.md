# Verification ledger, 2026-12-11: manual fulfilment, migrations, SMTP, browser, PayPal

Each result is recorded on its own, at the level of evidence it actually is. **A result at one level is never promoted to another.**
Levels used here, weakest first:

| Level | What it is | What it can never show |
|---|---|---|
| L1 code review / grep | Reading the code, searching for callers | That the code behaves as read |
| L2 isolated test | One test file on a throw-away PostgreSQL (`src/server/testing/testdb.ts`: own server, temp directory, never `DATABASE_URL`) | That the rest of the suite still passes |
| L3 full integration run | `npm run test:integration` over every file | Browser behaviour, a real provider |
| L4 browser test | A real browser on an isolated dev server and database | Production build, a real provider |
| L5 local SMTP sink | Real worker + real SMTP transport against a TCP sink on 127.0.0.1 | Anything about a real provider |
| L6 external SMTP / PSP | A real provider (sandbox or live) | (the only level that shows provider behaviour) |

Nothing in this document is at L3 (full run), L4 (browser) or L6 (external) unless it says so. Not production verified. No production database was touched.

---

## R1. Licence-report "replace" path vs. the manual-fulfilment policy

**Policy** (owner-confirmed, `docs/LAUNCH-ROADMAP.md` update 2026-12-11): the team reviews orders and chooses/approves licence keys; payment confirmation must never deliver a licence; `fulfilOrder` is "the ONLY place a key is assigned to a customer".

### Finding (L1, code review) : the policy was NOT met

`decideLicenceReport(..., "replace")` in `src/server/repositories/licenceReports.ts`, reached by `POST /api/admin/support/<ticket>/licence-decision`:

* **Did it assign a key?** Yes. It picked a key itself (`reserveInTransaction`, `FOR UPDATE SKIP LOCKED`, first available key of the same product), created the `LicenceAssignment` directly and set the key `assigned`. The administrator chose a *decision*, never a *key*.
* **Did it deliver?** No: the key stayed `assigned` until the customer revealed it (same as a first delivery). Customer text says to open the order and "Show licence key".
* **Who could invoke it?** An administrator holding both `licences:manage` and `support:manage` (an ordinary `admin` has both). Not a customer, not a job, not payment code.
* **Explicit decisions required?** `confirm: true`, a note (5-1000 chars) and the decision. **No key selection**, no per-key approval.
* **Audited?** Yes (`licence_report.decide`), but `LicenceAssignment.assignedBy` was never set, so the new key had no staff attribution.
* **Why the guard missed it:** `manualFulfilment.integration.ts` only looked for the names `fulfilOrder` / `assignInTransaction`. This route used `reserveInTransaction` + `tx.licenceAssignment.create` and never named either.

So this was a second, **automatic assignment route** that the policy forbids.

### Change made
* `parse.ts`: `replace` now requires `replacementInventoryId` (a key the staff member chose); the other decisions refuse one.
* `licences.ts`: new single primitive `assignChosenReplacementInTransaction` (locks the named key; same product; in stock or lapsed hold; not past supplier expiry; follows `available -> reserved(for this line) -> assignment -> assigned` as the DB trigger requires; `assignedBy = admin:<id>`; fulfilment event `chosenBy: staff`).
* `licenceReports.ts`: no longer imports `reserveInTransaction`; no stock query decides anything; unusable choice => whole decision refused, nothing changes. New refusals `replacement_not_chosen`, `replacement_not_usable`.
* Admin page: a key selector (ids, supplier, date, short ref; **never a key value**) lists in-stock unexpired keys of the product; the Replace button is disabled until one is chosen.
* Guard test now also asserts: only `licences.ts` creates a `LicenceAssignment`; `assignChosenReplacementInTransaction` is named only in `licences.ts` + `licenceReports.ts`; `reserveInTransaction` only in `licences.ts`, `orders.ts`, `reservations.ts`; the report code contains no stock query.

### Evidence
| Check | Level | Result |
|---|---|---|
| `licenceReports.integration.ts` + `manualFulfilment.integration.ts` (new refusal cases: no key named, reported key itself, other product, unknown id, expired, held for another buyer, only-with-replace, concurrent same-spare, assignedBy recorded, spare untouched on refusal; strengthened guard) | L2 | 26/26 pass. Log: `logs/2026-12-11-replace-path-isolated.log` |
| `licenceExpiry.integration.ts`, `admin.test.ts` (updated to the staff-chosen model; no assertion loosened) | L2 | 44/44 pass. Log: `logs/2026-12-11-neighbour-suites-isolated.log` |
| `orderEmails`, `providerCases`, `admin.integration`, `welcomeEmail` neighbours | L2 | pass (107 of 110 in the first neighbour run; the 3 failures were exactly the tests that encoded the old auto-pick, updated above and re-run green) |
| Typecheck of `src/` and eslint of the changed files | L1-tool | clean |
| Full integration suite | **not run by me** | The frozen full run belongs to another session; its result is not mine to claim and this change was made after it. **A fresh full run is still required before this change is called verified at L3.** |
| Browser check of the new selector | **see R4** | |

---

## R2. Migrations `20261210000000_payment_transaction_id`, `20261211000000_licence_assignment_assigned_by`

New file `src/server/repositories/pendingMigrations.integration.ts`, **L2, throw-away embedded PostgreSQL** (no production, no developer database):

| Step | Result |
|---|---|
| Clean DB: all earlier migrations apply; new columns/index absent | pass |
| Both pending migrations apply to the clean DB; columns are nullable `text`, no default; no destructive statement in either file | pass |
| Application behaviour with the migrations: a staff-approved fulfilment records `assignedBy`; a paid payment path runs | pass (see caveat) |
| **Documented rollback** (parsed from each file's own "Rollback" comment, newest first) on a populated DB | pass: columns and index removed, row counts and assignment ids unchanged, integrity triggers still present |
| Re-apply over the populated tables after rollback | pass: existing rows get NULL (nothing backfilled), new fulfilment records `assignedBy` again |
| Applying a migration twice | fails loudly ("already exists"), as designed |

Result: 6/6 pass. Log: `logs/2026-12-11-migration-lifecycle-isolated.log`.

**Not covered / caveats.** (a) "Forward over a populated database" was exercised as rollback-then-reapply on a populated database, not by seeding old-schema data first. (b) The previous application version was **not** run against the rolled-back schema; only the SQL and the current application were exercised. (c) `providerTransactionId` is only asserted to exist and the write path to run: the fake provider supplies the value, so correctness of what a real provider stores is **not verified**. (d) Nothing was applied to any shared or production database; applying to production remains a separate, approved step with a backup.

---

## R3. Outbox worker + SMTP transport against a local SMTP sink

> **LOCAL WIRE-LEVEL SMTP VERIFICATION (L5). This is NOT external provider verification (L6).**
> It proves the application's own SMTP wiring and retry logic against real SMTP replies on a loopback socket. It proves nothing about a real provider: authentication, TLS, rate limits, SPF/DKIM/DMARC, bounces, deliverability or spam placement. An external SMTP test with real credentials is still required and has **not** been done.

New `src/server/mail/smtpOutbox.integration.ts` + `src/server/testing/smtpSink.ts`. Chain exercised: paid order -> `POST welcome-email` (admin API) -> real `sendEmails` job via `runJob` -> real `createSmtpTransport` (nodemailer) -> TCP sink. Result 5/5 pass. Log: `logs/2026-12-11-smtp-sink-local-wire.log`.

| Scenario | Confirmed |
|---|---|
| Delivery | Welcome email and payment receipt arrive; envelope `RCPT TO` = buyer, `MAIL FROM` = configured sender; `From`/`To`/`Subject`; `Message-ID` = `<outboxId@domain>`; body names the order, carries no key; row `sent`, `attempts=1`, `sentAt` and `providerMessageId` set; rerunning the worker or asking again sends nothing more; nothing assigned |
| Transient (451) | Row `pending`, `attempts=1`, `nextAttemptAt = now + backoffMs(1)`, provider reply recorded; NOT attempted before due (no new connection); delivered once after recovery |
| Permanent (550) | Retries to `MAX_ATTEMPTS` (8), then `dead`; one `email_dead` exception per dead email, no recipient address in it; worker never retries a dead email; admin retry re-queues (audited, closes its exception); still refused => dies at once with a **new** exception; fixed => delivered exactly once; retrying a sent email is refused (409) |
| Provider down | Dropped connection and closed port both leave the message `pending` with the failure recorded; never `sent`; delivered after recovery |
| SMTP not configured | `delivers=false` claims nothing: no attempt counted, nothing marked failed |

Side note: with the sink refusing every recipient, the payment receipt of the same order also dies and raises its own exception: correct behaviour, noted because it affects how many exceptions an operator sees.

---

## R4. Browser check (L4), manual, Chrome

Setup (isolated): throw-away embedded PostgreSQL on port 54371 (data dir `.dev-db-browser`, deleted afterwards), fresh `ENCRYPTION_KEY`, `next dev --webpack` on port 3418, fake payment provider, the application's SMTP transport pointed at a **local SMTP sink** on 127.0.0.1:2599, `JOBS_SECRET` generated locally. `.env.local` hash identical before and after; no other session's database or server touched; everything stopped and removed afterwards. Two paid orders were created through the customer API (fake provider); the rest was done in the browser as the fixture administrator.

| Area | Observed | Result |
|---|---|---|
| Email panel | Order page lists payment received / welcome / licence ready with per-stage status, attempts and times | pass |
| Validation | Welcome email with an empty reason: server 400, nothing queued, the page shows "reason must be 3 to 200 characters" | pass |
| Send | Welcome queued as "pending"; the real worker (HTTP scheduler endpoint) then delivered it to the sink: right recipient, subject, body, outbox id as Message-ID; no licence in it; nothing assigned | pass (L5 wire level only) |
| Errors + retry | Sink refusing (550), attempts pre-set to 7 **by SQL** (real backoff is up to 6 h), worker run: panel shows "Failed after the maximum number of attempts, 8 attempts" with a **Send again** control; clicking it with a reason wrote an `email.retry` audit row, re-queued it, and the worker then delivered it | pass (the 7-attempt shortcut is a test manipulation) |
| Key selector (order approval) | Checkbox list of key **ids only** (no values), the held key marked; "select 1 (2 selected)" disables Approve; exactly 1 enables it; approving with a key that was NOT the held one assigned exactly that key, `assignedBy` = the admin, order fulfilled, licence-ready queued | pass |
| Key selector (report replace, new) | Customer revealed and reported the key; ticket page shows a "Replacement key (you choose it...)" selector, Replace disabled until chosen; another order's held key not offered; choosing #3 assigned exactly that key, the old one became `invalid` + revoked, report `replaced` | pass |
| Permissions | welcome-email, licence-decision, email-outbox retry, fulfilment: no session -> 401, customer session -> 403 | pass |
| Console | no errors on the pages used | pass |

**Limits.** (a) Only the roles `admin` and `super_admin` exist and both hold these permissions, so there is **no weaker administrator to test**: "an admin without licences:manage / support:manage" cannot be exercised through the UI (covered at unit level by the permission tests only). (b) The administrator's two-step verification is not required under `next dev`. (c) The page rendered **without visual styling** in the screenshots (the stylesheet was served and attached, cause not investigated); layout, spacing and visual states were therefore **not** assessed, only behaviour and text. (d) The Replace dialog's "too-short note" and "chosen key becomes unusable between page load and submit" cases were not clicked through (the latter is covered by L2). (e) Chrome only; no mobile width; dev server, not a production build.
Sink log: `logs/2026-12-11-browser-check-sink-messages.log`.

## R5. PayPal sandbox and reconciliation

| Check | Level | Result |
|---|---|---|
| `paypal.test.ts` (unit) + `paypal.integration.ts` against a **fake PayPal** (capture, approval, decline, cancel, expired hold, webhook signature/replay, DENIED capture, refunds, reconciliation: agreement raises nothing / refund made only at PayPal is reported / lost capture is a late capture; Stripe unaffected; paid orders deliver nothing until staff approve) | L2, fake provider | 36/36 pass. Log: `logs/2026-12-11-paypal-offline-isolated.log` |
| PayPal **sandbox** (real PayPal API, sandbox buyer, real webhook delivery and signature) | L6 | **NOT DONE.** Needs `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_WEBHOOK_ID`, `PAYPAL_ENVIRONMENT=sandbox` from a PayPal developer sandbox app, plus a public HTTPS URL for the webhook. These must be set in your local environment, never in chat. |
| Reconciliation against real PayPal data | L6 | **NOT DONE**, same prerequisites |

The offline results show the application's logic against a stand-in for PayPal. They do not show that PayPal behaves as the stand-in does.

---

## R6. Integrated verification of the combined tree (L3, full run)

**Status of the overall work: IN PROGRESS** (browser quality pass on a production-like build, PayPal sandbox and external SMTP still open).

Snapshot: the whole uncommitted working tree of `licensehub-demo` (832 files from `git ls-files -co --exclude-standard`, excluding only `docs/verification/logs/`), fingerprint `3d3a7e4bde81b422` (sha256 over per-file sha256s). The fingerprint was identical **before and after** the run; all three other sessions were idle and asked not to edit (one confirmed idle with no processes). The tree is entirely uncommitted; nothing was staged or committed.

| Command | Result |
|---|---|
| `npm run typecheck` | exit 0 |
| `npm run lint` | exit 0 |
| `npm run catalogue:test` (unit) | 524 tests, 524 pass, 0 fail, 0 cancelled, **0 skipped** |
| `npm run test:integration` (`--test-concurrency=3`, 240 s per-test timeout) | 739 tests, 739 pass, 0 fail, 0 cancelled, **0 skipped**, 367.6 s |

Log: `logs/2026-12-11-full-suite-3d3a7e4b.log`. This is the first full run that covers the replacement-path rework, the pending migrations test, the SMTP sink test and the new concurrency tests. (Another session's earlier run, 722 integration / 524 unit at fingerprint `dc23b260`, predates those edits and is not relied on.)
Limits: PostgreSQL is the embedded test server, not a managed one; fake payment provider and fake PayPal; no browser, no production build, no real provider. A later edit invalidates this result.

### R6 re-run, 2026-12-13 (supersedes the 3d3a7e4b run for the current tree)

**Fingerprint `5f3b9469e5b4d8ea`**: sha256 over the per-file sha256s of `git ls-files -co --exclude-standard` (832 files, sorted with `LC_ALL=C`, excluding `docs/verification/logs/`), identical before and after the run. This is a different method from the one that produced `3d3a7e4b` and the quoted `04104b0bce571b5c`, so the values do not compare. The two UI edits in R8 (`globals.css`, `grid-cols-1`) are in this tree. No file was changed after 2026-12-11 14:05.

An earlier "final" run, `logs/2026-12-11-full-suite-final.log`, ended with no summary (750 passing lines, no failures, process gone). It is **not** a result and is not relied on.

| Command | Result |
|---|---|
| `npm run typecheck` | exit 0 |
| `npm run lint` | exit 0 |
| `npm run test:all` (unit, then integration at `--test-concurrency=3`) | exit 0. Unit: 524 tests, 524 pass, 0 fail, 0 cancelled, 0 skipped. Integration: 739 tests, 739 pass, 0 fail, 0 cancelled, 0 skipped, 505.9 s |

Log: `logs/2026-12-13-full-suite-5f3b9469e5b4d8ea.log`. Same limits as above (embedded PostgreSQL, fake providers, no browser in this run). Any later edit, including documentation, gives a new fingerprint; docs-only edits after this point do not alter tested code.

## R7. Replacement assignment: concurrency and consistency (L2, inside R6 as well)

New cases in `licenceReports.integration.ts` (17/17 pass, repeated 4 times with no flake): two administrators racing for the same key on two reports (exactly one wins; winner attributed to the right administrator via `assignedBy`; loser leaves keys, assignments, reports, audit, fulfilment events, outbox and messages unchanged and can then decide with another key); two administrators with different keys (both succeed, correct attribution, no key twice); a replacement racing a staff order approval for the same key (one wins, key assigned once); every refusal class leaves a before/after state snapshot identical; unauthenticated and customer sessions change nothing; the audit row names the chosen key and the acting administrator with no key value. Guard test: no other module can create an assignment or reserve a key (see R1).

## R8. UI quality on a production build (L4, browser; not part of any L3 run until R6 is re-run)

Setup: `next build` + `next start -p 3418` against an isolated embedded DB (127.0.0.1:54371), no commerce, no SMTP, throwaway keys and TOTP. Real stylesheet loaded (verified computed styles, not an unstyled page). Tools: Chrome (extension) and the repo's CDP driver in headless Edge with 390px device-metrics emulation.

Checked: keyboard-only operation of the admin console and the replacement selector, visible focus, accessible names, error states (validation, refusals), responsive layout at 390px.

Findings and fixes:
- Contrast: `--success` (`globals.css`) darkened `#15803d` -> `#136f37` (5.47:1 on its soft badge background). Fixed.
- Responsive overflow at 390px: dashboard 492px and order page 898px wide. Cause: single-column grids lacked `grid-cols-1`, so the track was `auto`, not `minmax(0,1fr)`. Added `grid-cols-1` to the admin grids. After rebuild every checked page fits 390/390 (`/admin`, orders, order, support ticket, exceptions, product, login, basket, `/`).
- Not changed (judged acceptable): `/` reports 3 elements wider than the viewport, a horizontal hero carousel clipped inside its container (document width is 390). Sub-24px targets are inline text links, the skip link (visible only on focus) and a 16px native checkbox with a larger label; inline links are exempt under WCAG 2.2 SC 2.5.8.

Limits: Chrome and headless-Edge emulation only; no real phone, no Safari/Firefox, no screen reader; 7 colours were not parseable by the contrast script and were not checked; the checkbox target size was not enlarged.
Status: the two edits above (`globals.css`, `grid-cols-1`) postdate the R6 full run. R6 must be re-run on a new fingerprint before the tree is called verified.


---

## Session of 2026-12-13

Fingerprints are produced by `scripts/tree-fingerprint.sh` (`full` = every non-ignored file except `docs/verification/logs/`; `code` = the same without `docs/` and `*.md`, so writing a result into this ledger does not change the fingerprint of the code it describes). The R6 fingerprint above (`5f3b9469e5b4d8ea`) was computed with the earlier one-line method and is not comparable with these.

### R9. Browser suites against the manual-fulfilment flow (L4, dev server with the fake payment provider)

Setup: embedded PostgreSQL on a throw-away database (`licensehub_e2e_throwaway`, new data directory per run), per-run `ENCRYPTION_KEY`, `next dev --webpack -p 3217` with `--max-old-space-size=6144`, Edge via the repo's CDP driver. Tree fingerprint (old method) at the start of runs 3 and 4: `28d0bc6192124563`; no file changed between them.

| Run | Log | Result |
|---|---|---|
| 1 | `logs/2026-12-13-browser-suites-run1-before-manual-fulfilment-fix.log` | `e2e:checkout` and `e2e:features` **failed**: both still expected automatic delivery ("Your licence is ready", fulfilled right after payment). They were stale against the manual-only requirement (the files said so in a header). Not a product defect: the product correctly left the order paid and unfulfilled. |
| 2 | `logs/2026-12-13-browser-suites-run2-f9-and-admin-warmup-failures.log` | checkout 128/128 after the suite rework; features F9 failed because the test never clicked "View licences" (licence lines load on request); admin aborted on a dev-server reload race. |
| 3 | `logs/2026-12-13-browser-suites-run3.log` | warmup exit 0; **checkout 128/128**, **features 38/38**, **a11y 39/39** (axe, desktop and phone; no new serious or critical violations); admin aborted at "product page after create" (14 of 52+ checks ran: the run fails its own minimum). |
| 4 | `logs/2026-12-13-browser-suites-run4-admin-first.log` | fresh server and database, admin first: **admin 64/64, 0 failed, 1 SKIP** (A9 layout checks need a compiled stylesheet; the webpack dev server has none). |

Reworked suites: S2 now asserts payment assigns nothing and queues no licence email, then an administrator selects the held key and approves through `POST /api/fulfilment` in a second browser; S8 and S9 follow. F2 does the same; F9 opens the order's licences first. `e2e:warmup` also compiles the publisher and category pages. Evidence level: **L4 browser, dev server, fake provider, Chrome/Edge only**. Not shown: production build (the fake provider is refused there), mobile devices, Safari/Firefox, real payments, real email. The run-3 admin abort and the run-4 pass are the same code; the cause (dev-server hot reload after about 200 compiled routes) is documented in `e2e/README.md` and is **not** proven by this evidence beyond: the server log shows the new page rendered and the browser returned to the form, and the flow works on a warm server.

### R10. PayPal offline: failure recovery and duplicates (L2, fake PayPal)

Added to `src/server/services/paypal.integration.ts` (now 24 tests, 24/24 pass): PayPal down during capture (5xx, nothing paid, key still held, one capture after recovery); ambiguous capture (PayPal captured but the answer was lost: the shop re-reads PayPal, pays once, asks to capture once, delivers nothing); the same loss settled by the `CAPTURE.COMPLETED` webhook instead; one webhook delivered six times concurrently (one event row, one invoice, one capture); PayPal unreachable during signature verification (5xx so PayPal redelivers, no event recorded); a refund while PayPal is down (recorded `failed`, customer not shown as refunded, retry with the same key refunds once, `attempts` = 2); an ambiguous refund (PayPal refunded, answer lost: the retry adopts PayPal's own refund id and never refunds twice). No application defect was found; two of my first assertions were wrong about behaviour that was already correct. PayPal **sandbox**: still **BLOCKED** (no `PAYPAL_*` credentials; procedure in `docs/PAYMENTS-PAYPAL.md` section 4 and `docs/PAYMENTS-TEST-RUNS.md`).

### R11. External SMTP: tooling prepared, verification BLOCKED

`scripts/smtp-verify.ts` (`npm run smtp:verify`) checks `SMTP_URL`/`MAIL_FROM`, connects and authenticates, and can send one marked message to a test mailbox through the application's own transport; it never prints the URL or password. Checked here: unset configuration exits 3 (SKIP); a malformed `MAIL_FROM` exits 1; `--offline` passes on a well-formed pair; against the local SMTP sink the connect and send path works and the sink receives one message for the given recipient (it correctly labels a local host as not an external provider). Procedure and pass criteria: `docs/SMTP-EXTERNAL-VERIFICATION.md`. **No external provider has been contacted; external SMTP is BLOCKED** on credentials and a test mailbox.

### R12. Netlify scheduling (superseded by R14; kept as written on 2026-12-13 morning)

See the end of `docs/NETLIFY.md`. Status **APPROVAL REQUIRED**: the Free plan (300 credits, hard limit) is probably too small for about 200,000 function runs a month, and Netlify's scheduled-functions page itself was not read, so the one-minute minimum is unconfirmed. The external-scheduler alternative needs no code change.

### R13. Final integrated run (L3 + production build)

Tree: **code fingerprint `93512bffe75e0168`**, full `fce277d1e0844535` (835 files), identical before and after, taken from `scripts/tree-fingerprint.sh`. Commit `6d79d8c` plus nothing uncommitted except the two untouched items listed under "Not committed" below. Node v26.13.1, embedded PostgreSQL, fake providers.

| Command | Result |
|---|---|
| `npm run typecheck` | exit 0 |
| `npm run lint` | exit 0 |
| `npm run test:all` | exit 0. Unit: 524 tests, 524 pass, 0 fail, 0 cancelled, 0 skipped (6.9 s). Integration: **746** tests, 746 pass, 0 fail, 0 cancelled, 0 skipped, 344.6 s (R6 had 739; the 7 new are the PayPal failure-recovery tests, R10). Total 1,270 |
| `npm run build` | exit 0 (Next.js 16.4.6, Turbopack) |

Log: `logs/2026-12-13-final-suite-93512bff-attempt2.log`. The first attempt (`...-attempt1-stale-dev-types.log`) had tests passing but typecheck and build **failed** because `.next/dev/types` left by my dev-server browser runs polluted `tsc` (documented in `e2e/README.md`); after deleting the git-ignored `.next` directory the identical code passed. The browser suites (R9) were run on the previous tree fingerprint (old method `28d0bc6192124563`), before the ledger and docs edits; no `src/` file changed between that run and R13.

Not committed: `e2e-fail-admin.png` (a modified, tracked failure screenshot overwritten by test runs) and an untracked stray file `bizz storefront"` dated 2026-11-30 whose origin is unknown. Neither was touched or deleted.

### Requirement status after 2026-12-13 (evidence level in brackets; "local" = this machine, fake or stand-in providers)

| # | Requirement | Status | Evidence / what is missing |
|---|---|---|---|
| 1 | Manual-only fulfilment (incl. replacement) | **VERIFIED** (L2 integration, guard test, L4 browser S2/F2) | R1, R7, R9, R13 |
| 2 | Stripe payments | IMPLEMENTED, locally verified; test-mode run **BLOCKED** | no Stripe test keys (T10) |
| 3 | PayPal payments | IMPLEMENTED, locally verified (fake PayPal, 24 cases); sandbox **BLOCKED** | no `PAYPAL_*` credentials, no public HTTPS webhook URL |
| 4 | Email outbox, retry, dead-letter, stages | **VERIFIED locally** (integration + local SMTP sink); external SMTP **BLOCKED** | no provider credentials, no test mailbox |
| 5 | Customer storefront and checkout | **VERIFIED** on dev server (checkout 128/128, features 38/38) | production build cannot run the fake provider; no real device, Safari or Firefox |
| 6 | Admin console | **VERIFIED** on dev server (admin 64/64, own fresh run) | production MFA path covered only by integration tests |
| 7 | Accessibility | automated **VERIFIED** (axe 39/39); manual keyboard pass in R8 | no screen-reader test |
| 8 | SEO | IMPLEMENTED; earlier audit 151/154 and Lighthouse SEO 100 are from a previous session and were **not re-run today** | Search Console/real domain **BLOCKED** (Q2) |
| 9 | Database integrity, migrations | **VERIFIED locally** (clean and populated isolated databases) | managed PostgreSQL (Neon) not touched: **APPROVAL REQUIRED** |
| 10 | Backup and restore | local cold-backup drill passed in an earlier session | Neon PITR / restore drill **BLOCKED** (P10/Q8) |
| 11 | Security | IMPLEMENTED; probes and sweep scripts exist and `LICENSEHUB_SECURITY_AUDIT.md` records earlier results; **not re-run today** | CSP enforcement needs staging reports (P11) |
| 12 | Performance and load | measured locally (service-level K2 and HTTP ladder); HTTP 500/1,000 readers failed locally | staging load test **APPROVAL REQUIRED** (Q4) |
| 13 | Scheduled jobs | IMPLEMENTED and tested (six Netlify functions, registry test, overlap guard) | platform run and plan: **APPROVAL REQUIRED** (R12) |
| 14 | Monitoring and error reporting | IN PROGRESS (`job_stale` watchdog, exceptions page, integrity check) | external error monitoring/uptime **BLOCKED** (Q7) |
| 15 | Deployment, rollback, runbooks | IMPLEMENTED as documentation and config checks (`deploy:check-env`, NETLIFY.md) | no deployment: **APPROVAL REQUIRED** |
| 16 | Legal, tax, seller identity, catalogue, stock | **BLOCKED** on the owner (P12) | |

Counted honestly: of 16 requirement areas, **6 are VERIFIED at the local level** (1, 4-local, 5, 6, 7-automated, 9-local; items 4 and 9 carry an external or managed-service remainder), 7 are IMPLEMENTED with remaining work that needs credentials, an environment or approval (2, 3, 8, 11, 12, 13, 15), 1 is IN PROGRESS (14), 1 needs the owner (16) and 1 is partly verified earlier but not re-run (10). **None is verified at sandbox, staging or production level.** That is not 100%, and no percentage is claimed.


---

## Session of 2026-12-13, part 2 (provisional decision: Netlify Free)

### R14. Scheduling: cadence redesign for the Netlify Free plan (L2 offline; platform behaviour NOT verified)

Owner decision: Netlify Free is the provisional plan; nothing was bought and no external scheduler was created. Netlify's own pages (read 2026-12-13): scheduled functions on all plans, UTC, published deploys only, 30-second limit; Free = 300 credits a month, hard limit; deploy 15 credits, bandwidth 20 per GB, web requests 2 per 10,000, functions compute 10 per GB-hour at 1 GB. The pages state no minimum cron interval and no retry behaviour.

Change (code): `src/server/jobs/schedule.ts` is now the single source of each job's interval; the registry text, the stale-job watchdog (`alertOperators`, `checkIntegrity`) and the six `netlify/functions/jobs-*.mts` crons follow it. New cadence: `sendEmails` 5 min (was 1), `releaseExpiredReservations` 10 (was 1), `settleStalePayments` 10 (was 5), `alertOperators` 15, `reconcilePayments` and `checkIntegrity` hourly; minutes staggered so no two jobs share a firing minute (cron comma lists). Why each is safe is argued from the code in `docs/NETLIFY.md` "Scheduling": a lapsed hold is taken over inside the reservation query, payment is refused after the hold, the stale job only acts after hold + 10 minutes, and no job allocates or delivers a key. Ticks per month fall from 99,360 to 21,600 (function runs from 198,720 to 43,200). Tests: new `schedule.test.ts` and `cronCadence.ts` (cron literal equals the interval; no shared minute; business bounds such as email at most 5 minutes and holds at most half the shortest hold; alarm within a working day); `netlifyTrigger.test.ts` now compares against `schedule.ts`; `jobs.integration.ts`, `alertOperators.integration.ts`, `lifecycle.integration.ts` (50 tests) pass on the new constants.

Measured (`npm run jobs:measure`, embedded PostgreSQL, empty queue): 4 to 34 SQL statements and 1.5 to 10.4 ms per run (table in `docs/NETLIFY.md`). Estimated, **not measured**: 44 to 125 credits a month for the jobs if instances stay warm, 229 to 309 if every run is a cold start, for database round trips of 10 to 80 ms (`scripts/jobs-usage-estimate.py`). Conclusion recorded in the docs: Free is not safe to leave unattended; read Usage for a week after the first deploy (APPROVAL REQUIRED for any later spending). **Status: IMPLEMENTED and tested offline; platform execution BLOCKED until a deploy is approved.**

### R15. Production-mode security, smoke, SEO and dependency checks (L4-local)

Logs `logs/2026-12-13-prodmode-*.log`; production build on a throw-away database. security:probes **31/31**; smoke **passed, 2 skipped**; `npm audit --omit=dev` **0 vulnerabilities**; SEO audit **151/154** (unchanged: three pages over the 300 KB HTML budget). Page-weight cause measured and recorded in `LICENSEHUB_PERFORMANCE_REPORT.md`: inline box-art SVG on every card, serialised twice. Not fixed (needs a visual review). Limits: local build, local database, not staging; CSP still report-only; no external scanner or penetration test.

### R16. Backup and restore preparation (tooling L2-local; managed database BLOCKED)

`scripts/restore-verify.ts` (`npm run restore:verify`) and `docs/BACKUP-RESTORE.md`. Drill log `logs/2026-12-13-restore-verify-drill.log`: passes on a healthy database; exits 1 for a wrong key, a corrupted ciphertext and a missing migration. No dump was restored (`pg_dump` is not installed here) and no Neon operation was performed. **Status: IMPLEMENTED; real restore drill BLOCKED** (tools, Neon, approval).

### R17. Fixed in passing

`checkIntegrity` had the 15-minute interval of `alertOperators` hard-coded for the watchdog; it now reads `schedule.ts`.

### R18. Final integrated run after R14-R17 (L3 + production build)

Code fingerprint **`9f0c9abb99f51d51`** (full `1fc09473b0465cb0`, 842 files), identical before and after. `npm run typecheck` exit 0; `npm run lint` exit 0; `npm run test:all` exit 0: unit **528** tests, 528 pass, 0 fail, 0 skipped (R13 had 524; the 4 new are `schedule.test.ts`); integration **746**, 746 pass, 0 fail, 0 skipped, 341.6 s; `npm run build` exit 0. Log: `logs/2026-12-13-final-suite-9f0c9abb.log`. The browser suites (R9) were run on the earlier tree; since then only job cadence, the watchdog constants, new scripts and documentation changed, none of which the browser suites exercise, but they were **not re-run** on this fingerprint. The production-mode checks (R15) ran on a build of the tree at code fingerprint `842860cdf1616447`, taken before `checkIntegrity`'s constant change and the restore tooling; they were not repeated either.

### R19. Page weight: card box art no longer repeated in the RSC payload (L2 unit guard + L4-local production build, browser render check)

Measured on `next start` (NODE_ENV=production) on a throw-away database, `scripts/prodmode-local.sh up` then `node scripts/measure-pages.mjs http://localhost:3300`, one GET with no cookies. Logs: `logs/2026-12-13-pageweight-before.log`, `…-after.log`, `…-render-check-after.log`.

| Page | HTML raw before → after | HTML gzip before → after | Flight (RSC) raw before → after |
|---|---|---|---|
| `/` | 683,102 → 621,356 | 59,553 → 54,307 | 266,770 → 201,725 |
| `/products` | 703,855 → 513,784 | 47,073 → 36,182 | 357,519 → 165,048 |
| `/products/adobe-creative-cloud-pro` | 369,285 → 304,980 | 35,417 → 30,173 | 170,178 → 108,196 |
| `/publishers/fixture-publisher` | 200,881 → 192,185 | 25,894 → 24,748 | 82,038 → 73,162 |

JavaScript referenced by a page: `/` unchanged (716,072 to 716,805 raw); the other three pages rose by about 31 KB raw and 8 KB gzip (e.g. `/products` 665,156 to 696,294 raw, 205,836 to 213,836 gzip), because the art components now ship to the browser. Change: `ProductBox3D` and `ProductArtwork` are client components, so their SVG is in the HTML only; the server-rendered card passes them `artFields(product)` (nine fields) instead of the whole product. Unit guard in `boxArt.test.ts` fails if either stops being a client component or the card passes the whole product.

**Corrections to R16/Q5.** (a) The earlier "123 KB gzip" for `/products` is not reproduced: this baseline gzips to 47 KB on the same page. The measurement method of the earlier figure is not recorded, so the two are not comparable and the 123 KB figure should not be relied on. (b) The earlier diagnosis (box art "paid for twice") was right for `/products` and `/` (flight fell by 192 KB and 65 KB), but the planned remedy (cacheable `<img>` routes) was not needed and was not done. It would also have lost the page fonts inside the artwork, because an SVG in `<img>` cannot use the page's font variables.

Not measured: rendering time, Largest Contentful Paint or hydration cost of 24 client SVG cards (the added JS is the only hydration evidence); no real network. Visual check: `e2e/render-check.mjs` 24/24 (desktop 1280 and mobile 390; four pages; no console error or hydration exception, art painted, no horizontal overflow) and one screenshot of `/products` read by eye; no pixel-diff against the previous build was made (the previous build was overwritten before it could be captured). Remaining weight is the server-rendered card markup (HTML and flight both carry it) and 200+ inline SVGs on the home page.

### R20. Backup and restore drill, local, genuine (L2/L4-local; NOT a pg_dump, NOT Neon)

`scripts/backup-restore-drill.sh`, log `logs/2026-12-13-backup-restore-drill.log`: **14 passed, 0 failed**, about 3.7 minutes. A cold physical backup of a throw-away embedded PostgreSQL 18 cluster (clean stop, byte copy, sha256 manifest: 2,267 files, about 81 MB, identical to the source), restored into a fresh directory and started as a second cluster. Compared with the source: every table's row count (55 tables, 314 rows), 32 migrations, 176 indexes, 553 constraints (all validated). `restore:verify --sample 100000`: right key decrypts all 10 keys (exit 0); wrong key exit 1; no key exit 2; one corrupted ciphertext exit 1 (9 of 10). The production build served the catalogue (50 products) and accepted a fixture customer's sign-in from the restored database. A backup without `global/pg_control` does not start; a restore missing the licence-inventory data file fails verification (exit 1).
Limits: the data are the fixtures (10 keys, 0 orders), so order relationships and large-volume behaviour were not exercised; a cold copy of a stopped cluster is not a production backup method (use the provider's backups or `pg_dump`); same binaries and OS on both sides, so no cross-version restore; no point-in-time recovery; the encryption key was per-run, so the custody-of-the-real-key step is still the owner's. **A pg_dump/pg_restore drill against a managed database remains BLOCKED** (no `pg_dump` here; Neon needs approval).

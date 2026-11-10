> **Superseded 2026-11-10** by [docs/LAUNCH-ROADMAP.md](docs/LAUNCH-ROADMAP.md). Dated 2026-11-07; the code has since gained Stripe, SMTP, support, coupons and more, and the Windows test-teardown hang is worked around. Read as history.

# Completion gap analysis

Status at 2026-11-07; categories express evidence, not a guarantee. A launch blocker may overlap another category. Refer to [handoff](CODEX_HANDOFF.md) for verification scope.

## Completed and verified in this audit

* B6 implementation is present in `src/server/rateLimit.ts` and `src/server/services/authHandlers.ts`: separate verify address, resend account/address and password-change session rules. The defaults are 20, 5, 20 and 10 per hour respectively. Fourteen dedicated PostgreSQL integration cases passed with the teardown qualification below.
* The non-database suite passed 339/339; lint and typecheck passed. These establish the checks actually run, not full journey correctness.
* The three reported commits exist with the reported scopes: B6 `e7db684`, M2-0 `a308b84`, limiter documentation `b1bcccb`. M2-0 removes the specific `check(true, ...)` pattern and includes database/DOM comparisons, separate admin browser, ownership denial, masking and independent key decryption. This source inspection does not independently establish that all assertions are effective or that the historical fault-injection run occurred.

## Implemented, insufficiently verified here

| Area | Evidence and remaining verification |
| --- | --- |
| Catalogue, search, filtering, product pages | Store routes and catalogue code exist; unit tests passed. Browser, mobile, accessibility and production data remain unverified. |
| Auth and admin | Customer sessions, verification/reset, admin RBAC and MFA exist; B6 verified separately. Production MFA and end-to-end email require real environment verification. |
| Cart, checkout, consent and return | Implemented in commits `752b247` and `d0828a0`, routes and `docs/CHECKOUT.md`; full journey not rerun. Legal text is explicitly placeholder (`src/lib/legal.ts`). |
| Orders, payments, fulfilment, keys and refund ledger | Schema and services exist, including fake-provider path and refund records; production provider, real money, concurrency, reconciliation and browser regression are not verified. |
| Admin products, imports, stock, customers, orders, refund and audit | Implemented surfaces and docs exist. Individual write workflows and production RBAC have not been re-exercised here. |
| Jobs, outbox, expiry, retries and exception records | Models, code and `docs/JOBS.md`/`docs/ORDER-LIFECYCLE.md` exist. Configured host scheduler, delivery and operational coverage are not established. |
| M2-0 browser suite | Documented historical 124/124 and mutation exercise are prior report, not this audit's run. Does not exercise a real PSP, email delivery, production build, mobile, accessibility, production MFA, admin mutations or multi-buyer load. |

## Partial or absent

* Real PSP adapter, real email transport, provider settlement/reconciliation and dispute handling; refund and outbox infrastructure do not substitute for these.
* Customer support/refund request workflow, defective-key replacement, invoices/credit notes and comprehensive sales reports require further implementation or confirmed scope. Dashboard stock visibility is not a complete alerting system.
* Discounts, broader promotions, guest checkout, self-service data export/deletion, finer roles and multi-currency are absent or incomplete; priorities depend on owner decisions. Existing `discountCents` is not evidence of coupon functionality.
* Production deployment, independent staging, scheduled jobs, WAF/body limits, monitoring, backup/restore, key rotation/escrow and least-privilege database roles require implementation or external evidence. Exceptions coverage, provider reconciliation and notification templates need an explicit acceptance review, not a blanket complete label.
* K1 production/provider-mode browser automation and K2 concurrent buyer load verification remain open. K2 has not been started. Infrastructure, accessibility and responsive visual checks remain open.

## Launch classification

These are proposed gates, not legal conclusions; the owner and relevant advisers must confirm scope and requirements. Production readiness is not established.

**A — Before real customer payments:** chosen PSP and written acceptance, live-safe adapter and authenticated webhooks, payment/refund reconciliation and failure handling; real transactional and account email delivery; approved consent, policies, seller identity, tax and market configuration; authorised catalogue; verified inventory concurrency, encrypted-key custody and restore; safe production configuration, scheduled jobs, monitoring and tested backups; a workable refund/support process and applicable invoice/credit-note arrangements. Existing fake provider, refund ledger and stale-payment job do not prove these gates.

**B — Before public launch:** approved public-facing business/legal/support information and privacy handling, secure deployment and access controls, monitored operations and restore capability, accessible usable customer journeys, and owner-approved launch acceptance. A non-transactional preview can have a narrower gate only if the owner defines its audience and confirms that ordering stays disabled.

**C — Controlled rollout, if the owner accepts the operational arrangement:** richer reports, automated low-stock notifications, dedicated support ticket tooling, replacement automation and detailed exception workflows can follow an explicitly staffed and tested manual process where suitable. The essential customer support, refund and incident response itself cannot be deferred.

**D — Candidate post-launch enhancements:** guest checkout, discount codes, additional currencies, finer roles, advanced analytics and supplier integrations, subject to owner scope. Root roadmap and backlog disagree about guest checkout and discounts. Business and adviser decisions are listed in [decisions](BUSINESS_DECISIONS_REQUIRED.md).

## Test result detail

On Windows, `$env:TEST_DATABASE_URL=''; node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --import ./scripts/register-alias.mjs --test --test-timeout=240000 src/server/services/authRateLimits.integration.ts` started a temporary embedded PostgreSQL server. All 14 cases printed passes, but teardown waited indefinitely. An independent diagnostic starting and stopping the same test harness printed `DISCONNECT_BEGIN`, `DISCONNECT_END`, then `STOP_PENDING` with a live PostgreSQL child and pipe/process handles. The test's `after` awaits `t.stop()`; the harness disconnects Prisma, closes its admin pool and calls `embedded-postgres.stop()`. That package launches `taskkill /pid <pid> /f /t` on Windows and waits for the child exit, without checking taskkill's outcome. A direct `taskkill` for the diagnostic's identified temporary server returned `ERROR: Access denied` in the sandbox. Stopping that specific child with permission produced `STOP_COMPLETED`. Stopping the independently identified temporary server for the B6 run with permission let the runner finish: 14 passed, 0 failed, 0 skipped, exit 0. This establishes a sandbox/Windows test teardown failure in these runs, not an application defect; it does not exclude other open handles on other platforms. The final result was assisted cleanup, not a normal unattended run. An older interrupted temporary directory remained but its PID was not running; it was left untouched.

Proposed infrastructure fix, requiring separate approval: make embedded PostgreSQL shutdown report and bound child-process termination failures, await and inspect the Windows terminator's exit/error, and avoid hiding hung resources or using forced test-runner exit; verify failure and normal cleanup on Windows and CI PostgreSQL. No fix is implemented. No migrations, fixtures or destructive tests touched the development database. Real provider, full integration and browser testing were not performed. This review does not establish exhaustive correctness of every route, migration or historical claim.

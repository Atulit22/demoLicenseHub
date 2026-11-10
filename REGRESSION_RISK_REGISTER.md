> **Partly superseded 2026-11-10** by [docs/LAUNCH-ROADMAP.md](docs/LAUNCH-ROADMAP.md): the risk table is still a useful acceptance list, but the status claims around it are dated 2026-11-07.

# Regression risk register

Risk controls are proposed acceptance checks, not claims that these checks were run in this audit. Use disposable databases, synthetic keys and fake or sandbox providers as appropriate.

| Area | Regression to prevent | Verification before accepting changes |
| --- | --- | --- |
| Stock and fulfilment | Oversell, duplicate assignment, stranded holds, lost key, cross-order leakage. | PostgreSQL concurrent reservations/fulfilment, retries and expiry; independently reconcile assignments, statuses and counts. K2 remains open. |
| Payment and refunds | Duplicate charge/refund, replay, out-of-order event, late capture or inconsistent ledger. | Idempotency and signature/replay integration tests, fake failure paths, then real-provider sandbox reconciliation. |
| Checkout and cart | Client-controlled prices, incorrect tax/consent snapshots, lost merged cart, duplicate order. | Server totals and transaction assertions, browser happy/error paths, repeat submission and current legal versions. |
| Key security | Plaintext in admin/API/email/logs, unauthorized reveal, irrecoverable ciphertext after key changes. | Ownership and role tests, masked admin output, access audit, independent decrypt and restore/rotation drill with synthetic keys. |
| Auth and abuse controls | Account takeover, admin MFA bypass, cross-account lockout, proxy spoofing or enumeration. | Auth/RBAC and B6 PostgreSQL tests, production MFA and trusted proxy tests against real deployment topology. |
| Jobs and mail | Concurrent work duplicates, expired lease loss, silent message loss or secrets in persistent outbox. | Overlap, crash/retry, idempotency and provider delivery tests; validate separate token-email path and actual scheduler. |
| Catalogue and administration | Unauthorized resale, accidental pricing/stock changes, broken import or rollback. | Authorization/orderability, import/rollback and audit tests; verify public pages do not expose operational inventory details. |
| Database and migrations | Loss of real data, changed constraints, incompatible history. | Review migration SQL; apply on disposable copies first, test upgrade and restore; never reset or overwrite development/production DB. |
| Documentation and configuration | Stale guidance enables commerce or invalid legal/tax settings. | Compare documentation to current code and deployment; verify commerce gate, legal versions and required owner approvals. |
| Production operations | Deployment, backup, key custody or monitoring failure. | Staging release, least-privilege checks, recovery drill and operational alerts before launch. |
| Test infrastructure | A teardown hang or forced exit masks failures and leaves disposable database processes. | Require normal termination, inspect child termination errors, bound teardown and verify no owned child/pool remains; do not treat forced exit as a pass. |

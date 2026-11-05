# LicenseHub — Production Readiness

Security, payments, database, infrastructure and reliability: what exists (verified 2026-11-05), why each remaining
change is needed, and whether it blocks launch. Recommendations avoid new technology unless it solves a specific
problem.

**Verdict:** the application core is production-grade; the **deployment, operations and edge layers are not built**.
Not launchable for real money until the blockers in §12 are closed.

---

## 1. Database: SQLite vs PostgreSQL

**Already decided correctly: PostgreSQL.** The live app (`licensehub-demo`) runs on PostgreSQL via `@prisma/adapter-pg`.
The concurrency design depends on PostgreSQL features SQLite lacks: row-level locks with `FOR UPDATE SKIP LOCKED`
(reservations), concurrent writers, `CHECK` constraints and partial indexes added in the integrity migrations.

Action: **archive the root-level SQLite scaffold** (`testtest/src`, `testtest/prisma`, `dev.db`) so nobody deploys it.
No migration work is needed.

Production requirements:

| Item | Why | Launch-blocking |
| --- | --- | --- |
| Managed PostgreSQL with PITR (≥ 7 days) + daily logical backup off-provider | Orders and keys are irreplaceable; PITR undoes bad deploys | **Yes** |
| Monthly restore drill (to staging) | A backup never restored is a hope, not a backup | **Yes** (first drill before launch) |
| TLS required on DB connections (`sslmode=require` or stricter) | Credentials and keys-in-transit (ciphertext) | **Yes** |
| Separate roles: migrator (DDL), app (DML, no DELETE on audit/ledger tables), reporting (read-only) | Limits blast radius of an app compromise; makes audit log tamper-evident | **Yes** |
| Connection pooling sized for host (PgBouncer or provider pooler, transaction mode) | Serverless/many instances exhaust connections | Yes if serverless |
| `prisma migrate deploy` in the release step, backward-compatible migrations | Zero-downtime deploys | **Yes** |
| Commit the 3 untracked migrations | They exist only on one laptop | **Yes — now** |

## 2. Concurrency and atomic inventory allocation

Already correct and tested (400 integration tests on real PostgreSQL):

- Reservation picks keys with `FOR UPDATE SKIP LOCKED`, all lines or none.
- `LicenceAssignment.inventoryId` UNIQUE — a key cannot be assigned twice even by buggy code.
- Every order/payment state change runs under an order row lock in one transaction.
- Payment start re-locks and re-checks the exact held keys before creating a payment.
- Refund requests serialise on the order lock; total refunded can never exceed captured.

Remaining:

| Gap | Why | Blocking |
| --- | --- | --- |
| Scheduled `releaseExpiredReservations` | Stock counts and admin views show phantom reservations | **Yes** (cheap) |
| Auto-cancel unpaid `pending` orders after hold | Order list hygiene, customer clarity | Yes |
| Stale `payment_pending` resolution via `retrievePayment` | Abandoned or lost-webhook payments never settle | **Yes** |
| Load test: 200 concurrent buyers, 50 keys | Prove zero oversell under real HTTP + pool limits | **Yes** |

## 3. Payment gateway integration

| Item | Status | Required |
| --- | --- | --- |
| Provider-neutral interface, idempotent start, server-side amount | Done | — |
| Webhook signature verification over raw body, constant-time | Done (fake) | Implement for chosen provider using its SDK's verifier |
| Replay ledger `(provider, eventId)` | Done | — |
| Amount/currency mismatch → rejected + remembered | Done | Also alert (exception) |
| Real provider adapter | **Missing** | **Blocking** |
| Provider written acceptance of key resale | **Missing** (business) | **Blocking** |
| Webhook body size limit before buffering | Checks length *after* `request.text()` | Enforce at edge/host (e.g. 256 KB) — **Blocking** |
| Late capture (paid after order failed) | Silently ignored | Exception + auto-refund — **Blocking** |
| Reconciliation (provider vs ledger, daily) | Missing | **Blocking** |
| 3DS / SCA | Via hosted page | Verify in test mode |
| Card-testing defence | Missing | Provider risk rules + checkout CAPTCHA + velocity limits — **Blocking** |
| Disputes | Not modelled | Webhook → exception + revoke keys — High |
| `PAYMENT_PROVIDER=fake` refused in production | Done | Keep a test that proves it |

## 4. Licence encryption and access control

Done: AES-256-GCM with random IV, versioned ciphertext (`v1`), HMAC fingerprint for duplicate detection, keys never
logged (redaction), owner-only reveal, per-customer rate limit, `LicenceAccessLog`, no-store responses, admin sees key
only by explicit action (verify it is audited).

Required before **any real key** is imported:

| Item | Why |
| --- | --- |
| Split `ENCRYPTION_KEY` into `LICENCE_ENC_KEY` + `LICENCE_FP_KEY` with key IDs | One key currently does both; rotating encryption would break duplicate detection |
| Key rotation script (re-encrypt stock under new key version) | Compromise response |
| Escrow: key stored in host secret manager **and** an offline sealed copy with two custodians | Losing the key makes every unsold and sold key unrecoverable |
| Restore drill: restore DB + key into staging, reveal one key | Proves recovery |
| Consider KMS envelope encryption (post-launch) | Reduces key exposure in app memory |

## 5. Authentication security

Done: scrypt passwords, server sessions with hashed tokens, secure cookie flags in production, email verification and
reset tokens hashed + expiring, admin TOTP MFA (required in production by default), recovery codes, invitations,
session revocation, Origin-based CSRF protection (verified live), DB-backed rate limits.

Gaps:

| Gap | Fix | Blocking |
| --- | --- | --- |
| Rate-limit identity spoofable (`X-Forwarded-For` first hop) | Merge `TRUSTED_PROXY_HOPS` fix from `origin/audit/final-delivery-review` | **Yes** |
| verify-email / resend-verification / customer password change not rate-limited | Add limiters | Yes |
| No per-account lockout / CAPTCHA after failures | Turnstile/hCaptcha after N failures | Yes |
| Ordering does not require a verified email | Gate payment start on verified email | Yes (fraud) |
| Admin console reachable from the internet | IP allow-list or SSO/zero-trust in front of `/admin` + `/api/admin` | High |
| `NEXT_PUBLIC_SITE_URL` must equal served origin exactly | Startup check + docs; one canonical host with redirects | Yes |

## 6. Application security

| Item | Status | Blocking |
| --- | --- | --- |
| Security headers (HSTS, XFO, nosniff, referrer, permissions) | Done | — |
| Content-Security-Policy with nonces | Missing | High (report-only at launch, enforce soon after) |
| Input validation (strict body parsers, unknown keys rejected) | Done | — |
| SQL injection | Prisma + tagged `$queryRaw` | — |
| XSS sinks | None found in prior audit | — |
| Request body size limits | Buffered before check | **Yes** (edge) |
| Dependency audit in CI | Missing | Medium |
| Pen test | Not done | High |
| WAF / bot management / DDoS absorption | Missing | **Yes** |

## 7. Email delivery reliability

Today: `unconfiguredSender` silently drops every message in production. Required:

- Provider with SPF, DKIM, DMARC on the sending domain; dedicated transactional stream.
- **Transactional outbox**: write the email row inside the same transaction as the state change; a job sends with
  retries/backoff; provider message id stored; bounce/complaint webhook updates status.
- Startup check: refuse to start in production when commerce or accounts are enabled and no sender is configured.
- Never put licence keys in emails.

Blocking: **Yes.**

## 8. Refund correctness

Done and tested: ledger, ≤ captured invariant under concurrency, provider idempotency key = refund id, `processing`
until provider confirms, retries, cumulative `payment.refunded` reconciliation without double entries, revealed-key
policy (`REFUND_REVEALED_KEYS`), key revocation on full/line refund.

Remaining: real provider adapter; credit notes (if not merchant-of-record); customer notification; exception on
failure; refund policy text matching `REFUND_REVEALED_KEYS`.

## 9. Monitoring and observability

| Item | Status | Blocking |
| --- | --- | --- |
| Structured JSON logs with secret redaction | Done (to stderr) | — |
| Log shipping + retention + search | Missing | **Yes** |
| Error monitoring (exceptions with release tags) | Missing | **Yes** |
| Health/readiness endpoint (DB reachable, migrations current) | Missing (`/api/health` 404) | **Yes** |
| Uptime + synthetic checkout monitor | Missing | Yes |
| Business alerts (fulfilment failed, late capture, low stock, reconciliation) | Missing | **Yes** |
| Request correlation id end-to-end | Admin API has `requestId`; extend to logs | Medium |

## 10. Infrastructure

| Item | Status | Blocking |
| --- | --- | --- |
| CI (typecheck, lint, unit, integration on Postgres, build, E2E) | Missing | **Yes** |
| Staging environment mirroring production, provider test mode | Missing | **Yes** |
| Deployment definition (host config or Dockerfile), release = build + migrate + smoke test | Missing | **Yes** |
| Job runner (cron → authenticated internal endpoints, or Postgres queue) | Missing | **Yes** |
| CDN in front, origin only reachable from CDN | Missing | **Yes** |
| Domain, TLS, canonical host redirect | Missing | **Yes** |
| Secrets in host secret store; `.env.local` never deployed | Policy documented | Yes |
| Disaster recovery plan (RPO ≤ 5 min via PITR, RTO ≤ 4 h) | Missing | Yes |

## 11. Legal and operational

Business inputs (cannot be coded around): seller entity, company details, Terms, Privacy, Refund policy, licence terms,
cookie notice, EU withdrawal-right consent wording, tax rules per country from an adviser, invoice requirements,
publisher resale authorisations, GDPR records of processing and DPAs with providers, data retention periods.
All **blocking** for selling to consumers.

## 12. Launch blockers (consolidated)

1. Checkout UI + server basket.
2. Real payment provider + written acceptance + reconciliation + late-capture handling + card-testing defence.
3. Email provider + outbox + transactional templates.
4. Job runner (holds, stale payments, reconciliation, email retries, alerts).
5. Encryption key split, escrow, restore drill — before real keys.
6. Trusted-proxy rate-limit fix, body-size limit, WAF, DB roles + TLS.
7. Error monitoring, log shipping, health endpoint, business alerts.
8. CI, staging, deployment pipeline, backups + PITR + restore drill.
9. Legal pages, company info, tax rules, invoices, withdrawal consent.
10. Commit uncommitted work; merge the audit fix branch.

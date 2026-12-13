# Security audit, OWASP ASVS 5.0 Level 2 oriented (2026-12-10)

Scope: the code in this repository and a production build run locally on a throw-away database. **This is a self-assessment by code review plus tests; it is not a certification and not a penetration test.** Nothing was run against a hosted system, a real payment provider or real data. Earlier material: `docs/SECURITY-AUDIT.md`, `docs/final-audit/`.

## Tests run this session

| Check | Result |
|---|---|
| Production-mode probes `npm run security:probes` | **31/31** (after correcting two stale assertions, below) |
| Authorization + CSRF sweep `npm run security:sweep` (dev server, fixtures) | **168 route/method pairs, no findings** (anonymous never 2xx on non-public routes, customer never allowed on `/api/admin`, missing/foreign Origin refused on writes) |
| `npm audit --omit=dev` | 0 vulnerabilities (7 moderate in the ESLint/TypeScript dev toolchain, not shipped) |
| Unit tests / lint / typecheck | 519/519, clean, clean |
| Raw SQL review | every `$queryRaw` uses tagged templates or `Prisma.sql` parameters; no `$queryRawUnsafe`; sort order comes from a fixed map |
| XSS review | one `dangerouslySetInnerHTML` family (JSON-LD), serialised with `<` and U+2028/9 escaped and unit-tested; probe: a script in a query string is not reflected |
| Headers observed on the running build | HSTS, nosniff, `X-Frame-Options: DENY`, Referrer-Policy, Permissions-Policy, CSP (report-only), **COOP `same-origin-allow-popups` (new)**, no `X-Powered-By`; authenticated API responses `no-store`; private pages `X-Robots-Tag: noindex` |

Two probe assertions were stale, not defects: the jobs endpoint's GET is now an intentional bearer-secret trigger for Vercel Cron (probe now asserts GET without/with a wrong secret is 401); admin sign-in is limited to 10 failures per account per 15 min (same as customers), not 4 (probe updated). The limiter has an availability trade-off: anyone can lock an administrator's email out of sign-in for 15 minutes by sending 10 bad attempts (per-address limit 20).

## ASVS chapter summary (Level 2)

| Area | Assessment | Evidence / gap |
|---|---|---|
| V6/V7 Authentication, sessions | Strong | scrypt N=32768,r=8,p=3 with per-hash salt and rehash-on-login; dummy-hash timing equalisation; 256-bit random session tokens stored only as SHA-256; new token every sign-in; revoked on logout, password change/reset, disable; customer 30 d/7 d idle, admin 8 h/30 min idle; `__Host-` cookies, Secure, HttpOnly, SameSite=Strict. **Gap:** no breached-password check (decision B11, offline list recommended). |
| MFA | Strong for admins | TOTP mandatory in production (`403 mfa_required` until enrolled), recovery codes single-use, second-factor guess limits. **Gap:** none for customers (optional MFA not offered). |
| V8 Authorization / IDOR | Strong | 168-pair sweep; ownership checks return 404; role permissions (`permissions.ts`); customer session refused on admin API. |
| V3/V4 Web & API | Good | Origin check on every write, `Sec-Fetch-Site: cross-site` refused, no CORS, strict JSON content type, body-size caps (256 KB webhooks, 16 KB CSP reports). **Gap:** CSP is report-only and allows `'unsafe-inline'` scripts (T4); enforcing needs staging reports. |
| V5 Validation / injection | Strong | parameterised SQL, search input capped and LIKE-escaped, honeypot on registration, CSV exports neutralise formula cells, uploads typed by bytes (no SVG). |
| V11/V13 Cryptography, secrets | Good with one gap | AES-256-GCM, random 12-byte IV per key, HMAC fingerprints, constant-time compares, redacting logger (key-name based, depth-aware). **Gap F-S1: no key rotation path** (ciphertext carries `v1` but no key id; one `ENCRYPTION_KEY`). Losing or rotating it makes stored keys unreadable. |
| Webhooks / payments | Good | HMAC over the raw body, 5-minute tolerance, timing-safe compare, event ledger makes replays no-ops, amount/currency checked. Real provider traffic not tested. PayPal verification is being added by another session and was **not reviewed here**. |
| Rate limiting / API abuse | Good | DB-backed limiters for sign-in, account, registration, reveal, payment, order, support, export, cart creation; trusted-proxy hop diagnostics. **Gaps:** no limit on anonymous catalogue reads/search or unknown-slug lookups (edge control needed); in-process limits are per database, fine across instances. |
| V16 Logging, audit | Good | structured JSON logs with secret redaction; append-only audit tables enforced by triggers (3 present in a restored copy, verified); **gap:** no external log retention/alerting yet (needs host). |
| Backup security & recovery | Drilled locally only | see below |

## Backup and recovery drill (local, throw-away data directory)

pg_dump/pg_restore do not exist on this machine, so the drill is a **cold file-level backup**: clean `pg_ctl stop -m fast`, copy the 68 MB data directory, restart the original, start the copy on another port. Results: the copy accepted connections in **1.1 s**; row counts identical in 8 key tables; 30/30 migrations finished; the 3 append-only triggers present; a licence key from the restored database **decrypted to the original plaintext with the production `ENCRYPTION_KEY` and was refused with a wrong key**. This proves key custody is the recovery dependency (back the key up off-site, separately from database backups). **Not proven:** Neon point-in-time restore, logical dumps, backup encryption at rest/in transit, retention, restore time at production size. `docs/OPERATIONS.md` procedure remains un-rehearsed against Neon.

## Findings

| ID | Severity | Finding | Status |
|---|---|---|---|
| (none) | Critical/High | No critical or high issue was found in the reviewed areas. The earlier critical/high dependency advisories were fixed in P1. | - |
| F-S1 | Medium | No encryption-key rotation / key id | Open. Design: `v2.<keyId>...` ciphertext, `ENCRYPTION_KEYS` ring, decrypt by id, a dry-run-first re-encrypt script. Not built (touches the licence path another session is editing). |
| F-S2 | Medium | CSP report-only, `'unsafe-inline'` | Open (staging) |
| F-S3 | Medium | No edge protection for anonymous search/unknown-slug floods | Open (host WAF) |
| F-S4 | Low | Admin sign-in lockout can be triggered by a third party | Accepted trade-off |
| F-S5 | Low | No breached-password check; no customer MFA | Open (B11) |
| F-S6 | Low | Dev toolchain: 7 moderate advisories | Open, not shipped |
| F-S7 | Info | COOP header added | Done |

Not assessed: PayPal code (in progress elsewhere), infrastructure (Vercel/Neon settings, secret storage, TLS), social-engineering/admin process, denial of service beyond the load tests.


## Addendum 2026-12-13: re-run on a production build

Production build (`next build`, `next start`, `NODE_ENV=production`) on a throw-away database with the fixtures; logs in `docs/verification/logs/2026-12-13-prodmode-*.log`. `npm run security:probes`: **31 of 31** probes passed (development routes closed, jobs endpoint refuses callers without the secret, administrator cookie flags and two-step gate, CSRF and request-shape refusals, no account enumeration, weak passwords, reflected XSS and SQL-injection strings, unsigned webhooks, customer-data boundaries, response headers, rate limiting). `npm run smoke`: **all passed, 2 skipped** (the 404 for a draft product needs `--hidden`; HSTS is not checked over plain http). `npm audit --omit=dev`: **0 vulnerabilities**. Not re-run: `security:sweep` (needs the development server and the fake provider; it passed in an earlier session), and no independent penetration test, SAST tool or external scan has been done. This is local evidence on a local build, not staging evidence, and CSP is still report-only.

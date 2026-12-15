# Security test results (2026-12-15)

All runs local, on throw-away databases, fake or stub providers. No hosted system, no real provider.

| Run | Command | Result |
|---|---|---|
| Lint | `npm run lint` | pass, 0 findings |
| Typecheck | `npm run typecheck` | pass (after deleting stale generated `.next/dev`) |
| Unit tests | `npm run catalogue:test` | 567 / 567 pass |
| Integration tests | `npm run test:integration` | 777 / 777 pass (each file on its own embedded PostgreSQL with the real migrations) |
| Production-mode probes | `scripts/security-probes.mjs` against `next build` + `next start` | 31 / 31 pass: closed dev routes, jobs-endpoint secret, admin cookie flags and MFA gate, CSRF and request shape, no account enumeration, weak passwords, XSS and SQL-injection strings, unsigned webhooks, customer-data boundaries, headers, rate limiting |
| Authorization sweep | `scripts/security-sweep.mjs` on a dev server with fixture accounts | 171 route/method pairs, **no findings** |
| Browser: checkout and features | `e2e/run-isolated.sh checkout-features` | 131 / 131 and 38 / 38 pass (run earlier in the session at commit 8e76972, before the PayPal payee change, which the fake provider does not exercise) |
| Browser: admin, accessibility | not run | NOT RUN |

## Coverage against the requested list

| Topic | Where tested | Result |
|---|---|---|
| Unauthenticated admin access, unauthorized admin API, customer escalation | sweep, probes, `admin.integration.ts`, `admin.test.ts` | pass |
| Direct Server Action invocation | none exist | N/A |
| Invalid / expired sessions | `auth.test.ts`, session integration | pass |
| MFA failures | probes, admin integration | pass |
| Login brute force, rate limiting | probes (admin limit 10 per 15 min), unit | pass |
| Customer data isolation | payments/orders integration, probes | pass |
| XSS, CSRF | probes, sweep | pass |

## Honest limits
The probes send reflected-XSS and SQL-injection strings; they are not a full scanner or penetration test. Pages behind sign-in under a Content-Security-Policy, other browsers, and Vercel's real proxy chain were not exercised.

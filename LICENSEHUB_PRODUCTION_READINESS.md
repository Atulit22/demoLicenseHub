# Production readiness (2026-12-10): NOT READY

Reasons are external; code-level gates that can be proven locally pass (see LICENSEHUB_AUDIT.md).

| Area | Status | Evidence / blocker |
|---|---|---|
| Build, types, lint, unit, integration | Pass | this session |
| Dependency audit | Pass (0 prod vulns) | after overrides |
| Vercel config | Not done | no vercel.json; Hobby cron limit vs per-minute jobs; Node 22 must be set (no `engines`) |
| Neon connectivity / prod migrations | Unverified | no Neon account; build runs no migrations by design |
| Env vars | Checker exists (`npm run deploy:check-env`) | not run against real env |
| Stripe live/test | Unverified | fixtures only; needs keys and written Stripe acceptance |
| SMTP | Unverified | local sink only |
| Domain/HTTPS, monitoring, error tracking | Not configured | owner |
| Backups/recovery | Documented, not rehearsed | docs/OPERATIONS.md |
| Performance | Not load tested | K2 pending |
| SEO/a11y | robots/sitemap routes exist; axe clean per ledger (not re-run) | |
| Legal/tax/seller/catalogue | Placeholder | owner/lawyer/adviser |

No destructive or production operations were performed; all runs used throw-away embedded PostgreSQL.

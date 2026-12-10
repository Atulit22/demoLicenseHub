# LicenseHub audit (2026-12-10)

Evidence-first. "Verified" means run in this session (commands in LICENSEHUB_PROGRESS.md). Older docs (CODEX_HANDOFF, COMPLETION_GAP_ANALYSIS, etc.) are
superseded by docs/LAUNCH-ROADMAP.md and docs/COMPLETION-LEDGER.md; their claims were not relied on.

## Verified this session
| Check | Result |
|---|---|
| ESLint, `tsc` typecheck | pass |
| Unit tests (`catalogue:test`) | 489/489 |
| Integration tests (real PostgreSQL, embedded) | 683/683, 0 skipped |
| Production build (`next build`, no DB) | pass |
| `npm audit --omit=dev` | was 1 critical + 3 high (Prisma CLI transitive: cross-spawn, effect); fixed via `overrides`, now 0 |
| Spot-checks in code | key allocation uses `FOR UPDATE SKIP LOCKED` (repositories/licences.ts, reservations.ts); Stripe webhook = HMAC + timing-safe compare + 5-min tolerance (providers/stripe.ts) |

## The ten phases
| # | Phase | Status |
|---|---|---|
| 1 | Planning/architecture | Complete (docs current: LAUNCH-ROADMAP, COMPLETION-LEDGER); some stale docs carry banners |
| 2 | Frontend | Implemented; browser suites (124+29+50) and axe a11y (39 pages) reported in the ledger, NOT re-run today |
| 3 | Backend | Complete and verified by integration suite (683) |
| 4 | Database | Verified: 28 migrations apply, drift check is in CI; restricted role (`prisma/roles.sql`) tested, not applied to a hosted DB |
| 5 | Auth/security | Verified by integration + reported probes; CSP is report-only; breached-password check blocked on decision B11 |
| 6 | Integrations | Stripe, SMTP: implemented, tested against fixtures/sink only. PayPal: not implemented |
| 7 | Testing | Strong; browser suites not re-run today; CI has not been observed running remotely |
| 8 | Deployment | Not deployed. Docs target Netlify (netlify.toml) and Vercel (readiness doc); no vercel.json |
| 9 | Performance/monitoring | In-app alerts verified; no external monitor; K2 load test (200 buyers/50 keys) not done |
| 10 | Maintenance | Backup/restore procedure written, never rehearsed |

## Requirement classification
- **Complete and verified (today):** storefront/cart/checkout/orders/refunds/coupons/support/invoices/reports/admin/MFA logic at integration level; inventory concurrency; webhook idempotency and signature logic (fixtures); build, lint, types, deps audit.
- **Implemented but unverified:** real Stripe test-mode flow; real SMTP delivery; browser journeys on a production build; Vercel/Netlify runtime behaviour (proxy 404 lookup, `public/publishers` fs read, scheduler); backup/restore; CSP enforcement.
- **Partially implemented:** monitoring (in-app only); data deletion (export exists; deletion deliberately deferred to retention policy).
- **Missing:** PayPal; K2 load test; Vercel scheduler config; browser job observed green in CI.
- **Blocked by external dependency:** Stripe/SMTP/Neon/hosting accounts and credentials; legal texts, tax rules, seller identity; supplier stock and image rights; owner decisions B1-B11. Full list: docs/COMPLETION-LEDGER.md section 3.

## Defects found
| Sev | Finding | Status |
|---|---|---|
| High (CI) | Production dependency audit failing on new advisories (CI step would fail) | Fixed |
| Info | Working-tree change in `HeroSlider.tsx` and an untracked stray file belong to the owner | Left untouched |

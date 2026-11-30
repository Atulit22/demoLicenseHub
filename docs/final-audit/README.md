# Final delivery audit

Audit of the LicenseHub Next.js application, carried out on 2026-10-31 on branch `audit/final-delivery-review`.
No application code was changed.

| Doc | Read it for |
|---|---|
| [01-architecture.md](01-architecture.md) | How the system fits together: layers, directories, data model, workflows, config, commands |
| [02-review-findings.md](02-review-findings.md) | Issues by severity, with evidence, affected files and fixes |
| [03-delivery-plan.md](03-delivery-plan.md) | Readiness verdict, prioritised action plan, delivery checklist |
| [04-ui-ux-review.md](04-ui-ux-review.md) | UI/UX walk-through from a licence buyer's view: trust and legal information, purchase details, forms, mobile, accessibility, SEO |
| [06-api-database-exposure.md](06-api-database-exposure.md) | Can anything other than the frontend reach the APIs or database? Inventory of all 95 endpoints with their gates, each verified live as four kinds of caller, plus database hardening |
| [07-closeout.md](07-closeout.md) | Every finding above re-checked against the current code: done, already done, external, or open, with the proof |
| [05-security-abuse-protection.md](05-security-abuse-protection.md) | Bots, AI crawlers, DDoS, injection, script attacks, account abuse, licence fraud: what protects the app today and what is missing |

The existing design docs in `docs/` stay the source of truth for each subsystem. The audit links to them rather than repeating them.

## Summary

- **Code quality: high.** The layering is clear, it fails closed, RBAC is enforced by tests, writes are audited, and order, payment and licence flows are idempotent and safe under concurrency.
- **Ready as a catalogue site** once the deploy items are done (canonical host, `TRUSTED_PROXY_HOPS`, privacy page, CI). **Not ready for accounts** until an email provider is integrated. **Not ready for commerce** by design: see the checklist.
- Initial audit: 2 blockers, 2 high, 7 medium, 5 low. **After the fix commit:** both highs, 6 of the 7 mediums and 2 of the 5 lows are fixed, and M4 is mitigated. Still open: B1 (email provider), B2 (legal content), M2 (CSP), L1, L4 and L5, plus 5 low or deployment residuals from the post-fix review (R1–R5).

**UI/UX and abuse review (2026-10-31):** 29 UI/UX findings (plus colour contrast, verified as a pass), including an axe-core WCAG 2.2 AA audit of 10 pages. 4 are High: no legal or company information, prices shown without VAT, missing purchase details, and no withdrawal-right consent. 12 security findings. The application layer is solid (no SQL injection or XSS sinks; CSRF, clickjacking and session protections are in place and verified). The gaps are at the **edge**: no CDN/WAF, bot management or DDoS absorption (public HTML is `no-store`); no CSP; request bodies buffered before the size check (a 50 MB body was accepted into memory); the admin console is public and has no MFA; no human challenge on sign-up or sign-in; and carding and licence-fraud controls are needed before commerce.

**API and database exposure review (2026-10-31):** all 95 endpoint and method pairs were inventoried from code and probed live as anonymous, customer and admin callers. **0 access-control violations.** The gaps are in deployment and the database: the origin is directly reachable, which bypasses the WAF (A1); the admin API is public (A3); a single all-powerful database credential (D1); no database TLS requirement (D2); database network rules unspecified (D3).

## Verification run

**After fixes** (2026-10-31, Node 26, macOS arm64):

| Check | Result |
|---|---|
| `npm run typecheck` | Pass (0 errors) on a clean `.next` |
| `npm run lint` | Pass |
| `npm run catalogue:test` | Pass, 273/273 (+1 trusted-hop test) |
| `npm run test:integration` | Pass, 207/207 (+1 per-email limiter test; flaky test fixed) |
| `npm run build` | Pass with **no** `DATABASE_URL` set |
| Runtime (`next start` + seeded DB) | 10 storefront and admin routes return 200. Catalogue cache and admin invalidation work. Rate limit holds against a rotated `X-Forwarded-For`. `robots.txt` and `sitemap.xml` are served (63 URLs) |

**Before fixes**, on a clean `npm ci`:

| Check | Result |
|---|---|
| `npm run typecheck` | **Fails** on a clean checkout (`LayoutProps` missing). Passes with 0 errors after `npx next typegen` (M6) |
| `npm run lint` | Pass (0 problems) |
| `npm run catalogue:test` (unit) | Pass, 272/272 |
| `npm run test:integration` | 205/206. One flaky test that fails about 1 run in 3 (M7) |
| `npm run build` | **Fails** without `DATABASE_URL`. Passes (99/99 pages) with any value, even an unreachable one (M5) |
| `npm audit` | 0 in production dependencies. 16 moderate in the dev-only ESLint chain (L4) |

The before-fix run used the integration tests only; the after-fix run also exercised a production build over HTTP
(curl, not a browser).

## Progress log (for later sessions)

- 2026-10-31: full audit done (2bc87c9).
- 2026-10-31: fixes for M1, M4–M7, H1, H2, M3, L2 and L3 (da5acd8), then a post-fix review (R1–R5, one fix).
- 2026-10-31: UI/UX review (04) and security / abuse-protection review (05). Documentation only, no code changes.
- 2026-10-31: axe-core accessibility audit and contrast measurement added to 04 (U20 resolved as a pass, U26–U30 added).
- 2026-10-31: API and database exposure review (06), with re-runnable inventory and probe scripts in `tools/`. Documentation only. Next: B1 email provider, B2 legal content, M2 CSP, and the deploy items in [03-delivery-plan.md](03-delivery-plan.md). When a finding is fixed, mark it in 02 with the commit hash rather than deleting it.
- 2026-11-16: closeout against the current code ([07-closeout.md](07-closeout.md)): legal pages, request-gate hardening (streamed body cap, cross-site refusal), cart-creation limit, registration honeypot, public-payload allow-list test (and removal of stock count and supplier wording from the public view), JSON-LD, canonical and OpenGraph tags, AI-crawler switch, accessibility and copy fixes. External items are listed there.

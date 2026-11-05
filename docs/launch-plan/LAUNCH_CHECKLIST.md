# LicenseHub — Launch Checklist

Everything that must be verified **in the production environment (or a staging environment identical to it)** before
accepting real customers and real money. Every item needs evidence (screenshot, test run link, log, signed document).
"Code exists" is not evidence. Status as of the 2026-11-05 audit is in brackets where already known.

Sign-off required from: Technical lead · Business owner · Legal/tax adviser (marked ⚖).

---

## 1. Source and build

- [ ] Working tree clean; all migrations committed and pushed [**fails**: 98 uncommitted changes, 3 untracked migrations]
- [ ] Audit-fix branch merged into `main` [**fails**: `origin/audit/final-delivery-review` unmerged]
- [ ] Root SQLite scaffold archived; only the real app is deployable
- [ ] CI green on the release commit: typecheck, lint, unit, integration, build, E2E [local only today: 329 + 400 pass; no CI, no E2E]
- [ ] Build succeeds without `DATABASE_URL`
- [ ] `npm audit --omit=dev` shows no high/critical

## 2. Customer journey (Playwright, production build, provider test mode)

- [ ] Browse → filter → product → add to basket (server cart) [basket is local-only today]
- [ ] Register → receive verification email → verify
- [ ] Checkout: address, country, tax shown, VAT-inclusive total where required, Terms + withdrawal consent required
- [ ] Pay with success card → return page → order fulfilled → "licence ready" email → reveal key
- [ ] Pay with 3DS challenge card → success
- [ ] Declined card → order failed, keys released, "payment failed" email, retry works
- [ ] Abandon on provider page → keys released after hold; stale-payment job settles the order
- [ ] Double-click "Place order" and "Pay" → one order, one payment
- [ ] Price changed between basket and checkout → clear message
- [ ] Last key bought simultaneously by two customers → one succeeds, other gets "sold out"
- [ ] Unpaid order cancel by customer → keys released
- [ ] Report a problem / request refund → ticket created
- [ ] Forgot password → email → reset → sign in
- [ ] Invoice PDF downloadable for paid order (unless merchant-of-record)
- [ ] All customer pages pass axe (WCAG 2.2 AA) and work at 375 px

## 3. Admin journey (production build)

- [ ] Admin login with MFA; non-MFA admin is locked out in production
- [ ] Create product → price → map supplier with confirmed agreement + publisher authorisation → promote to commercial
- [ ] Import keys (CSV/XLSX); duplicates rejected; batch provenance recorded
- [ ] Low-stock and out-of-stock alerts received by email
- [ ] Fulfilment failure (no stock) → exception + alert → restock → Retry fulfilment → customer receives licence
- [ ] Full refund, partial refund, line refund in provider test mode → ledger, provider dashboard, credit note, email agree
- [ ] Refund failure → exception → retry succeeds
- [ ] Late capture on failed order → exception (+ auto refund per policy)
- [ ] Defective key replacement end to end
- [ ] Dispute (test mode) → keys revoked, exception
- [ ] Reports match provider dashboard totals for a test day
- [ ] Audit log records every admin write; app DB role cannot delete audit rows

## 4. Payments

- [ ] Provider account in live mode, business model accepted **in writing** ⚖
- [ ] Live webhook endpoint registered; signature verification proven with a live test event
- [ ] Webhook replay (resend from provider dashboard) → `duplicate`, no state change
- [ ] Fake provider refused when `NODE_ENV=production` (test passes)
- [ ] Provider risk rules / card-testing protection enabled; spend caps configured
- [ ] Daily reconciliation job ran clean for 7 consecutive days in staging
- [ ] One real low-value purchase and refund completed end to end in production before opening

## 5. Inventory and licence security

- [ ] Encryption and fingerprint keys split, with key ids
- [ ] Encryption keys stored in secret manager **and** escrowed offline with two custodians
- [ ] Restore drill done: DB backup + key restored to staging, a key revealed successfully
- [ ] Rotation script tested on staging data
- [ ] Only synthetic keys existed before the items above were ticked
- [ ] Expired-reservation sweep and unpaid-order auto-cancel running (job log shows runs)
- [ ] Load test: 200 concurrent buyers / 50 keys → zero oversell, reconciliation clean
- [ ] Reveal is owner-only, rate-limited, logged (spot-check access log)

## 6. Security

- [ ] Rate-limit identity uses trusted proxy hops; rotated `X-Forwarded-For` cannot bypass [**fails** on main]
- [ ] verify-email / resend / customer-password limited
- [ ] CAPTCHA on register, repeated login failures, checkout
- [ ] Body-size limit enforced before buffering
- [ ] CSP deployed (report-only minimum) with no violations
- [ ] HSTS, XFO, nosniff, referrer policy present (curl -I)
- [ ] `NEXT_PUBLIC_SITE_URL` equals the canonical origin; other hosts redirect
- [ ] Admin console behind IP allow-list or SSO gateway
- [ ] DB connections require TLS; least-privilege roles in use
- [ ] Secrets only in host secret store; none in repo, logs, fixtures (grep check)
- [ ] `/api/dev/outbox` returns 404 in production
- [ ] Penetration test completed; critical/high findings fixed

## 7. Email

- [ ] Sending domain: SPF, DKIM, DMARC pass
- [ ] All templates rendered and reviewed (verify, reset, order received, payment failed, licence ready, cancelled, refund, admin invite/reset, alerts)
- [ ] Outbox retries proven (provider outage simulation)
- [ ] Bounce/complaint webhook updates status
- [ ] App refuses to start in production without a delivering sender
- [ ] No licence key appears in any email

## 8. Infrastructure and operations

- [ ] Staging and production separated (DB, secrets, provider modes)
- [ ] Release pipeline runs `prisma migrate deploy` and a smoke test; failed migration aborts
- [ ] `/api/health` and `/api/ready` wired to host checks
- [ ] CDN/WAF active; origin not directly reachable
- [ ] PITR enabled; daily off-site backup; restore drill documented with RTO/RPO
- [ ] Error monitoring receiving events with release tags
- [ ] Logs shipped and searchable for ≥ 30 days
- [ ] Uptime monitor + synthetic checkout monitor alerting on-call
- [ ] Job runner healthy; job failures alert
- [ ] Domain + TLS (SSL Labs A or better); `robots.txt` and `sitemap.xml` served; unknown pages return 404
- [ ] On-call owner and escalation path named

## 9. Legal, tax, business ⚖

- [ ] Seller entity, registration, address, VAT id, support email shown site-wide [all null today]
- [ ] Terms, Privacy, Refund, Licence terms, Cookie notice published and versioned [all 404 today]
- [ ] Withdrawal-right acknowledgement wording approved and stored per order
- [ ] Tax rules from adviser loaded; every commercial product has a tax class [commerce disabled today: no rules]
- [ ] Invoice and credit-note format approved (or merchant-of-record confirmed)
- [ ] Publisher resale authorisations on file for every commercial product
- [ ] Countries allowed at checkout match legal/tax scope
- [ ] GDPR: records of processing, DPAs with host/provider/email, retention periods, export/delete procedure
- [ ] Refund policy text matches `REFUND_REVEALED_KEYS` setting

## 10. Support and operations readiness

- [ ] Support channel live with SLA; ticket queue staffed
- [ ] Runbooks: daily checks, restock, refund, replacement, provider outage (commerce kill switch), fraud, key custody, DB restore, admin on/offboarding, incident comms
- [ ] Help centre: activation guides for each launched product
- [ ] Staff trained on Exceptions inbox; dry-run week completed in staging

## 11. Go / no-go

- [ ] All P0 items in [IMPLEMENTATION_BACKLOG](IMPLEMENTATION_BACKLOG.md) done
- [ ] Sections 1–10 fully ticked with evidence
- [ ] Soft launch plan: limited catalogue, invited customers, daily reconciliation review for 2 weeks
- [ ] Rollback plan: `COMMERCE_ENABLED` off, banner, previous release ready

Signed: Technical lead ______ Business owner ______ Adviser ______ Date ______

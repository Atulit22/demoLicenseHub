# Completion plan

Ordered by value; "needs" lists what blocks it. Tasks that need no external input come first.

| ID | Task | Needs | State |
|---|---|---|---|
| P1 | Fix failing prod dependency audit | nothing | Done |
| P2 | K2 concurrent-buyer load test (200 buyers / 50 keys, invariant checks) | nothing | Next |
| P3 | Re-run browser suites (e2e:checkout/features/admin/a11y) on a throw-away DB and record results | nothing (needs Edge/Chrome, throw-away DB) | Next |
| P4 | Move browser runner into CI-observed state; confirm GitHub Actions green | push access / owner | Blocked (remote) |
| P5 | Scheduling on the Netlify Free plan (provisional, owner decision 2026-12-13) | first deploy (approval) to read real credit usage | **Implemented offline**: cadence redesigned (5, 10, 10, 60, 60, 15 min, staggered), tested; credit use is an estimate until Usage is read after the first deploy; paid plan or external scheduler = APPROVAL REQUIRED |
| P6 | Fix `public/publishers` runtime fs read for serverless (build-time list) | verify on first deploy | Open |
| P7 | Stripe test-mode end-to-end (checkout, signed webhook, refund, replay) on staging | Stripe test keys, staging deploy approval | Blocked |
| P8 | Real SMTP delivery + SPF/DKIM/DMARC | SMTP creds, domain | Blocked |
| P9 | PayPal | owner decision to add it + sandbox credentials; Stripe is the chosen provider today | Blocked |
| P10 | Backup/restore drill incl. key reveal from restore | Neon + pg tools | Blocked on tools and approval; `restore:verify` and docs/BACKUP-RESTORE.md are ready |
| P11 | Enforce CSP after staging report review | staging | Blocked |
| P12 | Legal/tax/seller identity/catalogue/stock | owner, lawyer, tax adviser | Blocked |

## Added 2026-12-11: SEO, scalability, security, performance (reports: LICENSEHUB_SEO_AUDIT.md, LICENSEHUB_SCALABILITY_AUDIT.md, LICENSEHUB_LOAD_TEST_RESULTS.md, LICENSEHUB_SECURITY_AUDIT.md, LICENSEHUB_PERFORMANCE_REPORT.md)

| ID | Task | Needs | State |
|---|---|---|---|
| P2 | K2 concurrent-buyer test | nothing | **Done**: 200/50 plus a 50/100/250/500/1000 simultaneous-checkout ladder, IN PROCESS (service layer, no HTTP), 0 integrity violations (load report A); a correctness test, not web capacity |
| Q1 | SEO: canonicals, OG, JSON-LD, noindex for private pages, listing indexing rules, head metadata for Googlebot | nothing | **Done** locally (audit 151/154, Lighthouse SEO 100) |
| Q2 | SEO: Search Console verification, sitemap submit, real `NEXT_PUBLIC_SITE_URL`, sitemap `lastmod` and category URLs | domain, owner | Blocked |
| Q3 | HTTP load ladder 50-1000 on local production build | nothing | **Done**; 500 and 1,000 concurrent HTTP readers FAILED (timeouts); not supported on this evidence. Single instance is good to about 50-100, four local instances to about 250. Staging re-run needed |
| Q4 | Staging load test on Vercel + Neon | staging approval | Blocked |
| Q5 | Page-weight reduction (SVG art, RSC payload), CDN caching decision (`s-maxage`), search index (pg_trgm migration) | owner decision / migration approval | Open |
| Q6 | Encryption-key rotation (key id + ring + re-encrypt script) | design approval; touches licence path | Open |
| Q7 | Error monitoring + log drain + uptime monitor | account + privacy approval | Blocked |
| Q8 | Neon PITR / pg_dump restore drill | Neon + pg tools | Blocked (P10); a local cold-backup drill passed |
| Q9 | Enforce CSP | staging reports | Blocked (P11) |

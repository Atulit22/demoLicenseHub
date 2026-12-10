# Completion plan

Ordered by value; "needs" lists what blocks it. Tasks that need no external input come first.

| ID | Task | Needs | State |
|---|---|---|---|
| P1 | Fix failing prod dependency audit | nothing | Done |
| P2 | K2 concurrent-buyer load test (200 buyers / 50 keys, invariant checks) | nothing | Next |
| P3 | Re-run browser suites (e2e:checkout/features/admin/a11y) on a throw-away DB and record results | nothing (needs Edge/Chrome, throw-away DB) | Next |
| P4 | Move browser runner into CI-observed state; confirm GitHub Actions green | push access / owner | Blocked (remote) |
| P5 | Vercel scheduling: decide plan (Hobby = daily crons only) or external scheduler for per-minute jobs; add vercel.json accordingly | owner decision on plan | Blocked |
| P6 | Fix `public/publishers` runtime fs read for serverless (build-time list) | verify on first deploy | Open |
| P7 | Stripe test-mode end-to-end (checkout, signed webhook, refund, replay) on staging | Stripe test keys, staging deploy approval | Blocked |
| P8 | Real SMTP delivery + SPF/DKIM/DMARC | SMTP creds, domain | Blocked |
| P9 | PayPal | owner decision to add it + sandbox credentials; Stripe is the chosen provider today | Blocked |
| P10 | Backup/restore drill incl. key reveal from restore | Neon + pg tools | Blocked |
| P11 | Enforce CSP after staging report review | staging | Blocked |
| P12 | Legal/tax/seller identity/catalogue/stock | owner, lawyer, tax adviser | Blocked |

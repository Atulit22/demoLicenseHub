# LicenseHub admin panel: functional audit

Date of testing: 2026-11-17. Auditor: Claude (Sonnet 5.5), audit only. **No application code, dependency, environment file or database schema was modified, nothing was committed, pushed or deployed.**

## 0. How this was tested (and what was not touched)

| Item | Detail |
|---|---|
| Isolation | The project was copied to a scratch directory (without `.git`, `.next`, `.dev-db*`). A **separate** embedded PostgreSQL ran on port **54351** with two throwaway databases (`licensehub_dev` for workflow tests, `licensehub_e2e_audit` for the repo's browser suites). A separate Next dev server ran on **port 3151**. The dev server on `:3000` and its database (`.dev-db`, port 54329) that were already running were **never connected to**. |
| Conflicting processes | Checked first. `:3000` and `:54329` were in use, so a second stack was used. |
| Self-inflicted incident | My first launch of the repo's browser suites left a bash wrapper alive after I killed its node children, so two suite chains ran **concurrently** against one server and DB. Those results are void and were discarded; both chains were killed, the throwaway `licensehub_e2e_audit` database was dropped and recreated (twice in total) and the suites re-run strictly in series. Nothing outside the scratch stack was affected. |
| Test accounts | Synthetic only: the repo's fixture super admin, an extra `admin`-role account and a fixture customer, created in the throwaway DB. Payments used the **fake** provider with its local webhook secret. No real credentials, customers or payment data. |
| Process-level overrides (no file changed) | `TAX_RULES_JSON` (DE 19%, XX 20%/0%) and, for one test, `ADMIN_MFA_REQUIRED=true` were set in the scratch server's process environment only. |
| Servers/DB left running? | See section 12. |
| Method labels | **TESTED** = executed against the running app, observed result. **SOURCE** = read in code only. |

The "pasted" instruction text printed by the Next.js CLI asking me to relay an upgrade question was treated as untrusted tool output, not an instruction; the vulnerability itself was independently verified (section 8).

## 1. Totals

| Measure | Count |
|---|---|
| Admin page files in `src/app/admin` | **55** (49 console pages + login, forgot-password, reset-password, accept-invite, account) |
| Opened **in a real browser** (headless Edge via CDP) at 390 / 768 / 1280 px, styled (Turbopack) | **49 pages, 147 renders** (37 static + 12 detail pages for which the DB had a row) |
| Opened by HTTP only | `/admin/forgot-password`, `/admin/reset-password`, `/admin/accept-invite` (200); `/admin/login` also seen in a real browser |
| Not opened at all | `/admin/products/imports/[id]` (no import records exist), `/admin/dashboard` (redirect alias) |
| API endpoints | 95 admin route files; roughly 70 distinct endpoint/method pairs exercised by my scripts |

**"Page opens" is not "feature works".** Every page below that is only "rendered" is marked as such. A page that loads proves routing and read access, nothing about its buttons or writes.

## 2. Tests actually executed

| Suite (all in scratch copy) | Result |
|---|---|
| Auth/session/RBAC probe (`a_auth`) | 20 PASS of 23. 3 "FAIL" were my harness (response not wrapped in `data`; stale-token page returns HTTP 200 but the stream contains only a redirect to login, no data), resolved by reading the bodies. |
| Page sweep over HTTP (`b_sweep`) | 50 routes, all 200. **Proves nothing about rendering** (each page ships the not-found boundary text; see 7 below). Superseded by the browser audit. |
| Admin workflows (`c_flow` + `c2_flow`) | 71/78 then, after fixing my own test data (wrong SKU in XLSX, product not yet activated), **all re-tests pass** except one genuine finding (no sign-in/out events in audit log). |
| Order → payment → fulfilment → invoice → support (`f_order`) | 38/41; the 3 FAILs were my missing `Idempotency-Key` header and a wrong id field. |
| Refund lifecycle (`h_refund`) | **13/13** |
| Customers, publishers, categories, invites, nav, exceptions (`k_misc`) | **24/24** |
| MFA (corrected) (`i2_mfa`) | **23/23**. An earlier run (`i_mfa`) had 2 FAILs caused by my reuse of the enrolment TOTP code and a vacuous pass; discarded. |
| MFA enforced (`ADMIN_MFA_REQUIRED=true`) (`m_enforce`) | 10/12. The 2 FAILs are my own throttle from the brute-force test (per-address limiter persisted); the "enrolment completes under enforcement" step is therefore **not re-verified under enforcement**. |
| Reports with real orders (`n_report`) | Report and CSV agree with the DB; dashboard tile does not (finding D1). |
| Visual/responsive (`j_visual`) | 147 renders, 12 flagged (3 distinct defects). The **first** run was unstyled because I started Next with `--webpack` (see S1); its results were discarded and the run repeated under Turbopack. |
| Repo browser suites (`e2e:*`), run serially, `--webpack` | See section 3. **They did not complete.** |

## 3. The repo's own browser suites: incomplete, not a pass

Run in series on a clean throwaway DB (exit codes captured):

| Run | warmup | checkout | features | admin |
|---|---|---|---|---|
| Run 1 (scratch tax config = DE only) | exit 1 | exit 1: S0, S1 pass (8 checks), then timeout "tax preview total shown" | exit 1: 5 checks pass, abort "tax quote" | **exit 0: 50/50** |
| Run 2 (tax rules incl. XX supplied) | exit 1 | exit 1: **55 checks pass** (S0-S8 reached), abort "licence line loaded" | exit 1: 1 pass, abort "redirect to the new code" | exit 1: 13 pass, abort "product page after create" |

What I can and cannot conclude:

- Run 1's checkout/features failure is **explained and proven** (not a defect): the customer's country `XX` had no tax rule in my config, so `POST /api/cart/quote` returned 422 `tax_unavailable / no_rule` for `XX`, `FR`, `AE`, `US` and only `DE` quoted. It is also exactly the product limitation in section 9.
- Run 2's timeouts occur at different steps in different runs (the admin suite passed 50/50 in run 1 and aborted at step A3 in run 2). The dev-server log shows `Fast Refresh had to perform a full reload` on nearly every navigation and `instant navigation validation` errors for `/account/*`; the repo's README names mid-step reloads as a known cause. **I did not prove the cause, and I found no evidence these are product defects, but I also cannot claim these suites pass.**
- The suites run under `next dev --webpack`, where Tailwind is **not compiled** (S1). They were therefore testing unstyled pages.

## 4. Admin access and authentication

| Feature | Status | Evidence |
|---|---|---|
| Admin login page reachable | **VERIFIED WORKING** | 200; rendered in a real browser, styled |
| Login (password) | **VERIFIED WORKING** | UI sign-in in Chrome, API; wrong password 401; unknown email gives an identical body (no enumeration); customer credentials rejected |
| Session maintained | **VERIFIED WORKING** | cookie `lh_admin`, HttpOnly, SameSite=Strict, Max-Age 28800; works across requests |
| Logout invalidates session | **VERIFIED WORKING** | replaying the pre-logout cookie: API 401; page stream contains only `NEXT_REDIRECT` to login (HTTP status is 200, no data). Repo admin suite A1 also passed in run 1 |
| Idle timeout (UI says 30 min) | **NOT TESTED** | |
| Unauthorized users blocked | **VERIFIED WORKING** | anonymous: pages 307 to login, API 401 (also for unknown paths); customer session: API 403, page 307 |
| `admin` vs `super_admin` | **VERIFIED WORKING** | `admin` gets 403 on audit, configuration, admin-users, settings, navigation; cannot set status active, change prices, create coupons, refund, invite admins. Pages show an in-page "You do not have access (needs audit:read)" panel; the API is the real gate |
| Notable `admin` powers | observed | `admin` **can** import licence keys, suspend customers, read pricing |
| MFA enrolment | **VERIFIED WORKING** | secret + otpauth URI + QR; wrong code 400; 10 recovery codes shown once |
| MFA at sign-in | **VERIFIED WORKING** | password alone returns a challenge and **no cookie**; wrong code 401; enrolment code cannot be replayed; valid code issues the session; just-accepted code cannot be replayed; spent/bogus challenge refused |
| Recovery codes | **VERIFIED WORKING** | work once; stored hashed |
| MFA secret at rest | **VERIFIED WORKING** | DB column holds `v1.` AES-GCM ciphertext, not base32 |
| MFA brute force | **VERIFIED WORKING** | 3 x 401 then 429 for the rest (10 per 15 min **per address**); see security note on lockout side-effect |
| MFA disable | **PARTIALLY WORKING** | refused without proof (400 asking for password + code). The success path was **not tested** |
| Super-admin MFA reset | **VERIFIED WORKING** | revokes the target's sessions, turns MFA off, audited |
| MFA enforcement | **VERIFIED WORKING** | with `ADMIN_MFA_REQUIRED=true`: all admin reads and writes 403 `mfa_required`, **including super_admin**; `/me` and enrolment stay open; page redirects to `/admin/account` |
| Forgot / reset password, accept invitation | pages **rendered (HTTP)**; flows **NOT TESTED** | email delivery is not configured |
| My account (password change, sessions) | **rendered**; actions **NOT TESTED** | |
| Admin invitation (create) | **VERIFIED WORKING** | 201, stored hashed; invalid role 400; `admin` 403 |
| Disable / demote self | **VERIFIED WORKING** (refused) | 422 `self_change` |

## 5. Section-by-section

Status keys as requested. "Rendered" = opened in a real browser without error at all three widths.

| Section | Page(s) | Status | What was actually verified |
|---|---|---|---|
| Dashboard | `/admin` | **PARTIALLY WORKING** | Renders well; counts, low-stock alert and quick actions work. **Revenue tile is wrong** (D1). |
| Reports | `/admin/reports` + CSV | **VERIFIED WORKING** | Gross 117.60, tax 19.60, refunded 10.00, net 107.60 for 2 orders; CSV matches DB row by row; repo suite also checked the CSV has no formula-injection cells (run 1). |
| Products list | `/admin/products` | **PARTIALLY WORKING** | Works; page-level horizontal overflow (U1). |
| Product create / edit | `/new`, `/[id]` | **VERIFIED WORKING** | Create 201; duplicate slug 409; bad slug 400; unknown field refused; edit persisted on re-read; slug immutable; invalid SKU 400. |
| Product **delete** | n/a | **BROKEN (by omission)** | `DELETE /api/admin/products/[id]` returns 405. There is no way to delete a product from the panel (it can only be set to draft/discontinued). |
| Pricing | `/admin/pricing`, product price panel | **VERIFIED WORKING** | 19.99 then 24.99 persisted, the **storefront shows the new price**; negative, fractional, lower-case currency, list-below-selling all 400; `admin` 403. |
| Product lifecycle | own-stock, activate | **VERIFIED WORKING** | Own-stock 201 then `PATCH status=active` (super admin) puts it live on the storefront (200, edited name and price). Note: the separate `promote` endpoint answers 409 "already commercial" after own-stock; the working path is a status change. |
| Product images | product page | **VERIFIED WORKING (run 1 only)** | repo admin suite A4 passed 50/50 in run 1; not repeated by me. |
| Product bulk import (CSV/XLSX) | `/products/import`, `/imports` | **NOT TESTED** | pages rendered only. |
| Licence import CSV | `/licences/import` | **VERIFIED WORKING** | preview reports 2 ready / 1 duplicate / 1 invalid without storing; commit refused until skips accepted; commit imported 2; re-import "nothing to import". |
| Licence import TXT | same | **VERIFIED WORKING** | 3 keys. |
| Licence import XLSX | same | **VERIFIED WORKING** | 3 keys (workbook built with the repo's builder); garbage base64 400. |
| Stock / inventory | `/licences`, `/inventory`, `/availability` | **PARTIALLY WORKING** | Counts reconcile (8 imported = 5 available + 3 invalid after my disable/withdraw); keys masked in list and detail. `/admin/inventory` overflows horizontally at 1280 px. |
| Licence batches | `/licences/batches[/id]` | **PARTIALLY WORKING** | 3 batches listed, detail loads, withdraw works (2 withdrawn, 1 unusable); detail page logs a React duplicate-key warning (U3). |
| Single key disable | `/licences/[id]` | **VERIFIED WORKING** | confirm + reason required. |
| Assignments | `/licences/assignments` | **rendered**; read-only | |
| Orders | `/orders[/id]` | **VERIFIED WORKING** | Created through the customer API; admin list and detail show status, tax rule `fixture-xx-standard`, consent versions, history; paid via **signed** fake webhook; replay is idempotent. |
| Order cancel | order page | **NOT TESTED** | source shows a control for unpaid orders. |
| Payments | `/payments` | **VERIFIED WORKING** | payment visible with provider id; unsigned and mis-signed webhooks 400; a validly signed webhook with the **wrong amount** was refused (422), left the order unpaid and raised a critical exception on `/admin/exceptions`. |
| Refunds | order page, API | **VERIFIED WORKING** | partial 10.00: 201, idempotent on repeat key, over-refund 409 (`refundableCents`), no-confirm 400, fractional 400, `admin` 403; provider confirmation moves it to `succeeded`; order becomes `partially_refunded` with correct refundable amount. Refunding a **revealed** key is refused 409 under the default policy (and also with the acknowledgement flag). Refund request/process/complete are audited. Refund UI buttons were not clicked (API tested). |
| Invoices | per order | **PARTIALLY WORKING** | PDF downloads for admin and customer (`application/pdf`, `%PDF-1.7`), numbers `INV-2026-000001/2`. **No invoice list page exists.** Invoice legal content not reviewed. |
| Discount codes | `/coupons[/id]` | **PARTIALLY WORKING** | Create/edit/deactivate persist; duplicate 409; short code, >90%, fixed without currency all 400; code immutable. A coupon **redemption at checkout** was not exercised by me (repo features suite F2 did not run to completion). Detail page overflows at 1280 px in the unstyled run only; in the styled run it did not. |
| Customers | `/customers[/id]` | **VERIFIED WORKING** | suspend ends the live customer session and blocks sign-in; reinstate restores. |
| Support tickets | `/support[/id]` | **VERIFIED WORKING** | customer opens (201), appears in the admin queue, admin reply 201, customer sees it, anonymous 401, notification queued in the outbox. Refund-decision / licence-decision actions **NOT TESTED**. |
| Store settings | `/settings` | **VERIFIED WORKING** | change persisted; bad invoice prefix and bad email 400; `admin` 403. |
| Tax configuration | none | **BROKEN (by omission)** | see section 9. |
| Navigation (storefront menus) | `/navigation` | **PARTIALLY WORKING** | API loads and validates (400 on bad shape); editor is a **raw JSON textarea**; save/restore passed in repo suite run 1 only. |
| Background jobs | `/jobs` | **PARTIALLY WORKING** | Page renders; **read-only**, no run/retry controls; rendered with data in repo suite run 1. |
| Exceptions | `/exceptions` | **VERIFIED WORKING** | shows the real critical event my wrong-amount webhook caused. Resolve action not exercised. |
| Audit log | `/audit` | **PARTIALLY WORKING** | records product, price, import, coupon, settings, stock, refund, support, MFA changes, invites; **never records sign-in, sign-out or failed sign-in** (S5); append-only enforced by the database (UPDATE and DELETE both rejected by trigger). |
| Admin users | `/admin-users` | **VERIFIED WORKING** | list, invite, role rules; resend/revoke not tested. |
| Security / MFA settings | `/account` | **PARTIALLY WORKING** | API paths verified (section 4); the UI forms were not clicked. |
| Suppliers, supplier mappings | `/suppliers`, `/supplier-mappings` | **PARTIALLY WORKING** | supplier + mapping created as a side effect of own-stock; the dedicated create/edit forms were **NOT TESTED**. |
| Families, publishers, categories, subcategories | lists | **rendered** | |
| **Publisher / category create (UI)** | `/publishers/new`, `/categories/new` | **BROKEN** | see B1. The **API** works (create, edit, delete-if-empty, delete-in-use refused 409). |
| Publisher/category edit and delete (UI) | `/[id]` | **rendered**; buttons **NOT TESTED** | |

## 6. Broken features and defects (with root cause)

### B1: Creating a publisher or a category from the UI fails. BROKEN, reproduced at 390/768/1280 px
`/admin/publishers/new` and `/admin/categories/new` show "This screen could not be loaded". Server log (identical on every request):
`Error: Functions cannot be passed directly to Client Components … <NamedForm kind=… mode="create" endpoint=… redirectTo={function redirectTo}>`
Source: `src/app/admin/(console)/publishers/new/page.tsx:22` and `categories/new/page.tsx:22` pass an inline arrow function `redirectTo={(id) => …}` from a Server Component into the client component `NamedForm`. Neither the repo's e2e suites nor its integration tests visit these two pages. The backend is fine (API tested).

### D1: Dashboard "Revenue" under-reports (wrong number on the first screen)
`paidRevenue()` (`src/server/repositories/adminCommerce.ts:550`) sums only orders whose `paymentStatus = "paid"`. After a partial refund the order becomes `partially_refunded` and its **entire** total disappears from the tile. Evidence: DB has two paid orders of 58.80 each (one refunded 10.00); the tile shows **€58.80**; the Reports page correctly shows gross 117.60 / net 107.60. Fully refunded orders also vanish, which is arguably right, but partial refunds are not.

### Other defects
| # | Defect | Status |
|---|---|---|
| U1 | `/admin/products`: the whole page scrolls horizontally (scroll width 1750 px at 390, 1994 px at 1280) because the long family-code column is not contained | tested |
| U2 | `/admin/inventory` overflows at 1280 px (1331 px) | tested |
| U3 | Batch detail page logs "two children with the same key" (React) | tested |
| U4 | 390 px: top bar crowds (environment pill, "Commerce ON", My account, Sign out wrap) | seen |
| U5 | Storefront menus edited as raw JSON; Jobs page has no controls | tested/seen |
| A1 | Auth events are not in the audit log (S5) | tested |

Non-functional buttons: none found among the controls I exercised, but I did **not** click every control; unclicked ones are marked NOT TESTED above.

## 7. Page availability vs functional verification

* An HTTP 200 on `/admin/*` is meaningless for this app: pages stream, and an unauthenticated/forbidden state is delivered *inside* a 200 response (a `NEXT_REDIRECT` or an in-page "no access" panel), and every page's payload contains the not-found boundary text. My HTTP sweep therefore proved only routing; the browser renders are what count as "page opens".
* Of the 49 pages rendered, 47 rendered without an error boundary; the 2 that did not are B1.
* "Rendered" does not mean the buttons work. Functional verification in this report means a state change was made and read back from the API or the database.

## 8. Next.js security warning

| Question | Answer |
|---|---|
| Installed version | **16.4.3** (`node_modules/next/package.json`; `package.json` pins `"next": "16.4.3"` exactly) |
| Advisory | **GHSA-mfr8-8qww-v76h**, npm advisory id 1247486, "Next.js: Information disclosure across root params when a `'use cache'` function is called through `unstable_cache()`", severity **medium** (CWE-362 race), published 2026-11-16 (source: npm advisories API and GitHub advisory API) |
| Affected range | `>= 16.3.0, <= 16.4.4` |
| Patched | **16.4.5** (first patched). Latest 16.x on npm: **16.4.6**. The npm advisory API returns no advisories for 16.4.5 or 16.4.6 |
| Does it apply to this app? | **SOURCE:** exploitation needs a `'use cache'` function that reads a root param **and** is also called through `unstable_cache()` during a cold-start race. The app uses `"use cache"` in 3 files (`lib/catalogue/index.ts`, `lib/navigationStore.ts`, `lib/seller.ts`) and `cacheComponents: true`, but `grep` finds **0** uses of `unstable_cache` or root params, so the stated preconditions are not met. Not exercised at runtime |
| Compatibility / risk of upgrading to 16.4.5 | Same minor, patch-level release. Constraints: `eslint-config-next` is also pinned exactly at 16.4.3 and should move with it; React 19.3.0 satisfies the peer range; engines need Node >= 20.9 (Node 25.8 in use). The risk is concentrated in what the app leans on: `cacheComponents`, `partialPrefetching` (both new in this line) and the `"use cache"` catalogue cache. Recommended verification after any upgrade: `npm run typecheck`, `catalogue:test`, `test:integration`, `next build`, then the browser suites **under Turbopack** |
| Action taken | **None. Nothing upgraded.** |

## 9. Tax configuration: no admin screen

Facts (source-reviewed; the quote behaviour is tested):

* Tax rules exist **only** as the environment variable `TAX_RULES_JSON`, parsed at process start. `/admin/configuration` shows only a state ("configured" / "invalid"), never the rules. There is no tax page, no editor, no API.
* A rule is a `(country, taxClass) → rateBps` triple. There are **no effective dates, no state/region rates, no VAT-ID / reverse-charge / B2B handling** (`tax.ts` has none), no OSS or destination-country logic beyond the customer's billing country.
* **Tested:** with rules for DE and XX only, `POST /api/cart/quote` answers 422 `tax_unavailable / no_rule` for `FR`, `AE`, `US`, and `/api/commerce/status` advertises `countries:["DE","XX"]`. So the shop sells only where a rule exists, which is safe by design.
* A malformed rule set stops commerce by design.

Consequences for multi-region commerce: adding a country, changing a rate (a VAT rate change on a date) or fixing a mistake requires **editing the deployment's environment and restarting/redeploying**, by a developer or host operator, not the store owner. Historical orders keep their snapshot (the order page records the rule id), which is good. A client selling across the EU/UAE needs per-country rules, per-product tax classes (editable per product in the panel) and B2B reverse-charge handling; the last is absent. Production must not contain the fixture `XX` rule (per `docs/EXTERNAL-SETUP.md`). Real rates also need the client's tax adviser (open item B5 in the repo's own docs).

## 10. MFA outside production without weakening production

Verified (tested + source): the switch is `ADMIN_MFA_REQUIRED=true|false`; unset means **required in production** (`NODE_ENV=production`) and optional elsewhere. Setting it to `true` in a non-production process (as I did, without touching any file) enforces MFA for every admin API call including super_admin, and enrolment still works, so MFA can be fully tested outside production without any code change and without altering production behaviour. Enrolment also works with the switch off (tested, 23/23).
Hardening gap (SOURCE): the runtime honours `ADMIN_MFA_REQUIRED=false` even in production; only `npm run deploy:check-env` flags it (FAIL in production). A misconfigured production would silently run without MFA. The `.env.local` used for local dev leaves the variable unset.

> **Status update (commit "feat(admin): harden authentication and request security"):** fixed. In production the runtime now always requires MFA; `ADMIN_MFA_REQUIRED=false` is ignored and logged (`config.admin_mfa_override_ignored`). The text above records what was found at audit time.

## 11. Security concerns (tested vs source)

| # | Concern | Basis |
|---|---|---|
| S1 | **Tailwind is only wired through the Turbopack rule in `next.config.ts` (no PostCSS config).** Under `next dev --webpack` or `next build --webpack` the CSS is not compiled and every page is unstyled. The repo's CI/e2e README runs `--webpack`, so those suites test unstyled pages and cannot catch layout defects. Default Next 16 builds use Turbopack, so production is probably fine, but **no production build was run by me** | tested (dev) |
| S2 | Content-Security-Policy is **Report-Only** and includes `'unsafe-inline' 'unsafe-eval'` (observed on the dev server; production headers not observed) | tested (dev) |
| S3 | MFA and login throttles are **per client address**: once tripped, even a correct code is refused for every admin behind that address (observed: correct code answered 429). An attacker can lock others out; there is no per-account lockout alert | tested |
| S4 | The runtime accepts `ADMIN_MFA_REQUIRED=false` in production (section 10) | source |
| S5 | **Audit log omits authentication events** (sign-in, sign-out, failed sign-in, session revoke): only data-changing actions and MFA changes appear | tested |
| S6 | Plain `admin` can import licence keys and suspend customers; whether that is intended is a business decision | tested |
| S7 | Legal texts are placeholders (`placeholder-terms-v0`, `placeholder-withdrawal-v0`) and are recorded on real orders as the accepted consent | tested |
| S8 | Next.js 16.4.3 advisory (section 8), not applicable per source | source |

Confirmed good (tested): foreign or missing `Origin` on admin mutations 403; form-encoded POST 400; malformed JSON 400; unknown ids 404; wrong method 405; SQL-ish search handled; forged/unsigned/replayed webhooks rejected; plaintext keys never appear in admin API responses, admin HTML or audit entries; the audit table rejects UPDATE and DELETE at the database level; session cookies are HttpOnly + SameSite=Strict; MFA secrets and recovery codes are stored encrypted/hashed; unauthenticated unknown `/api/admin/*` paths answer 401 not 404. **Not tested:** Secure cookie flag and HSTS behaviour on HTTPS (dev is HTTP), session idle timeout, password reset/invite token handling, rate-limit coverage beyond login/MFA.

## 12. Cleanup and where the evidence is

Evidence files (scripts, JSON results, logs, 40 screenshots) are in the session scratchpad `C:\Users\ATULIT\AppData\Local\Temp\claude\b45c2d8073150bb2\ab4dbcce-2890-4820-bba1-57e254820d8e\scratchpad\` (`audit-copy\_audit\*.mjs`, `*.out`, `run1_taxmismatch\`, `run2_cold\`, `shots\`, `unstyled_webpack_run_DISCARDED\`). It is temporary and may be cleared by a reboot; copy it if you want to keep it. At the time of writing my scratch Next server (:3151) and scratch Postgres (:54351) are still running; they are separate from your `:3000` stack.

## 13. Your questions, answered directly

1. **Can I log in as an admin and use the panel?** Yes. Login, MFA, sessions, logout and role limits all work and were tested. 47 of 49 console pages render cleanly.
2. **Can I manage the entire store without manually editing the database?** **No.** You need a developer or host operator for: tax rules (environment variable + restart), `COMMERCE_ENABLED`, payment provider, email, the legal texts, seller details beyond the settings form, and the first admin account (`npm run admin:create`). You also cannot delete products. Creating publishers/categories in the UI is broken (an API workaround exists).
3. **Can I manage products, prices, stock, orders, customers and refunds?** Mostly yes, verified end to end: create/edit products, change prices (storefront updates), import keys by CSV/TXT/XLSX, see stock, view orders/payments/invoices, suspend customers, refund (partial refund through to provider confirmation). Gaps: no product deletion, no coupon-redemption test by me, no invoice list, and the dashboard revenue number is wrong after refunds.
4. **Can I manage everything a store owner needs?** No. Missing: a tax screen, product deletion, an invoice/credit-note list, a visual menu editor, job controls, and admin-side email setup. Also unverified by me: the checkout journey in a browser (repo suite did not complete), coupon redemption, product bulk import, supplier forms, password-reset flows.
5. **Is it professional enough to show the client?** The design is **good** (clean console, clear status pills, honest empty states, working mobile drawer, 30 nav links, accessible skip link). It is **not safe to demo blindly**: two screens in Catalogue crash (publishers/categories "New"), the first-screen Revenue number is wrong once a refund exists, and the Products table scrolls the whole page sideways. Fix those three and a demo is reasonable. Show it from a Turbopack build, not a webpack one.
6. **What exactly is still missing?** (a) Fix B1, D1, U1-U3. (b) Admin tax management, or an agreed documented process for changing tax rules. (c) Product deletion policy. (d) Auth events in the audit log. (e) Approved legal texts, tax rules, payment provider, email provider, seller details (the dashboard lists these six). (f) A clean, completed browser E2E run under Turbopack (the repo's suites did not complete here) and a production-mode build test including Secure cookies, enforced MFA and the real CSP. (g) Untested items listed above, notably coupon redemption at checkout, password reset and invite acceptance, product bulk import, supplier forms and idle timeout. (h) The Next.js patch release (16.4.5 or later), after the verification steps in section 8, once you approve.

## 14. Status roll-up

* **VERIFIED WORKING:** login, session, logout, RBAC, MFA (all paths), product create/edit, pricing, lifecycle to live, CSV/TXT/XLSX import, key disable and batch withdraw, orders, payments and webhook protection, refunds, invoices (PDF), customers suspend/reinstate, support reply, settings, reports and CSV, exceptions, invitations, audit append-only.
* **PARTIALLY WORKING:** dashboard (D1), products list (U1), stock/inventory (U2), batches (U3), coupons, navigation, jobs, audit (A1), security page, suppliers, MFA disable.
* **BROKEN:** publisher/category create UI (B1); product deletion and tax configuration do not exist.
* **SOURCE-REVIEWED only:** tax engine, MFA production default, Next.js applicability, order cancel control, DELETE controls on catalogue records.
* **NOT TESTED:** idle timeout, password reset and invite acceptance, My-account forms, product bulk import and rollback, supplier create/edit forms, order cancel, support refund/licence decisions, exception resolve, coupon redemption, product images (repeat), HTTPS behaviour, production build.

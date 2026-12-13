# Performance and reliability report (2026-12-10)

Lab measurements only: Lighthouse 13, mobile emulation with simulated throttling, Edge headless, production build on a busy laptop (other sessions were running tests, so scores vary; medians of 3 runs, raw runs in `docs/load-results/lighthouse-*.json`). **No field data (real users) exists; Core Web Vitals from real traffic need CrUX/RUM after launch.**

## Core Web Vitals and scores (lab)

| Page | Perf before (median/3) | Perf after | SEO | A11y / Best practices | LCP after | CLS before -> after | TBT after |
|---|---|---|---|---|---|---|---|
| Home | 99 (one run in three had CLS 0.26 -> score 61) | 79-95 (see note) | 100 | 100 / 100 | 1.3 s (one slow run 5 s) | 0.26 intermittent -> 0.00-0.01 | 260 ms |
| Products list | 96 | 92-93 | 100 | 100 / 100 | 1.4 s | 0.004 -> 0.004 | 350 ms |
| Product page | 96 (one run 71, CLS 0.36) | 92-98 | 100 | 100 / 100 | 1.1 s | **0.36 intermittent -> 0.004** | 282 ms |

Note: Lighthouse produced some **failed runs (score 0)** under CPU contention in the final series; they are excluded from the ranges above and are visible in the raw file. The remaining spread (home 79-95, mainly LCP) is laptop noise plus the home page's 700 KB HTML, so **the home page does not reliably reach 90 here**; do not claim it does. LCP/CLS "good" thresholds (2.5 s / 0.1) were met in every successful run except the one slow home run.

## Changes made (each measured)

1. **Cold-load layout shift (CLS 0.28-0.36 -> 0.000 in 3 of 3 cold starts).** Culprit identified by Lighthouse: the footer jumped when the streamed content replaced a short skeleton. The Suspense fallbacks now reserve a full viewport (`min-h-svh`) on home, listing, categories, publishers, product and publisher pages.
2. **Proxy database queries per product page: 1.95 -> 0.05** (positive-only 20 s cache; `src/proxy.ts`, `src/lib/ttlCache.ts`).
3. **Mobile menu contents are rendered only when opened** (about 7% less HTML on every page: product 397 -> 369 KB; the desktop menu keeps the crawlable links).
4. **Head metadata for Googlebot** (SEO report F1); the "metadata for every visitor" variant was measured and rejected (home Speed Index 1.3 s -> 8.4 s).
5. COOP header, no performance impact observed.

## Open performance findings

* **Page weight:** home 672 KB, listing 728 KB, product 358 KB of HTML uncompressed (about 100 KB gzip); about 118-243 inline SVGs per page (generated product art) plus an inline RSC payload of 265-350 KB. This is the main server CPU cost (see scalability audit S4) and the main reason `seo-audit.mjs` flags 3 pages over 300 KB.
* **Total blocking time 100-640 ms** on the listing under CPU contention; hydration of the whole tree. Candidate: lazy-load the compare/wishlist/basket providers' UI, split the hero slider.
* No bundle analysis was done; no image optimisation measured (most reference products have no images).
* Database: no slow-query evidence at 55 products; see scalability S8/S10.

## Reliability and observability

* **Structured logging: exists** (`src/server/logger.ts`: JSON lines, level/event/time, redaction by key name at any depth, error messages scrubbed of connection strings; unit-tested). Output goes to stdout, which Vercel/Netlify capture; **no retention, search or alerting is configured.**
* **Error monitoring: none external.** In-app alerts exist (low stock, dead emails, stopped jobs, integrity violations, new tickets; `Admin > Exceptions`, `Jobs`). I did **not** add Sentry or similar: it needs an account, a DSN secret and a privacy decision about sending error data to a third party (your approval). Recommended: Sentry (or Vercel Observability) with `beforeSend` redaction, plus an uptime monitor on `/api/health`, plus a log drain.
* **Health:** `/api/health` checks the database (3 ms, `no-store`).
* **Failure behaviour under load:** see load report: correct but with congestion collapse above capacity; in the in-process purchase test (service layer, no HTTP) 1,000 simultaneous checkouts produced no 5xx or inconsistent state. That is a correctness result, not HTTP capacity: concurrent HTTP readers were demonstrated only up to about 250 on a 4-instance local setup, and 500 and 1,000 failed.
* **Backup and recovery:** local cold-backup drill passed (security audit); Neon PITR and a pg_dump drill are not done.
* **Jobs:** overlap guard verified (5 simultaneous triggers: 1 ran, 4 skipped, none left `running`); Vercel Cron scheduling is untested and Hobby plans allow daily crons only (plan P5).


## Addendum 2026-12-13: page weight on a production build (measured)

Local `next start`, throw-away database with the fixtures and the 54-product reference catalogue, no commerce. SEO audit (`node scripts/seo-audit.mjs http://localhost:3300`): 151 of 154 checks pass, the same three failures as before: HTML over 300 KB on `/`, `/products` and one product page.

| Page | Raw HTML | gzip |
|---|---|---|
| `/` | 683 KB | 97 KB |
| `/products` | 704 KB | 123 KB |
| `/products/adobe-creative-cloud-pro` | 365 KB | 65 KB |
| `/categories` | 202 KB | 36 KB |

Composition of `/products` (704 KB): 177 inline SVGs = 166 KB (about 40 product-card box arts of 3.7 to 4.6 KB each, the rest icons); the Next.js flight data in `self.__next_f.push` scripts = 357 KB (119 scripts; it serialises the same card markup a second time, so the box art is paid for twice); remaining HTML without scripts and SVG = 178 KB. The navigation is not the cause (a product name from the menu occurs twice in the page). **Cause: per-card inline SVG box art, doubled by the flight data.** Not fixed in this session because the fix, serving each product's box art as a cacheable image route (`/art/<slug>.svg`) and referencing it with `<img>`, changes how every product card is rendered and needs a visual review; it also needs alt text and an `Cache-Control` policy. Expected effect, unmeasured: roughly halving `/products` and `/`. On Netlify the transfer matters in credits (bandwidth is 20 credits per GB on credit-based plans): at 100 to 125 KB gzip a page, about 8,000 to 10,000 page views use 1 GB. This remains Q5 (Open).

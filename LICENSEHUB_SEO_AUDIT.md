# SEO audit (2026-12-10)

Method: `scripts/seo-audit.mjs` (new, read-only, 154 checks) against a production build (`next start`) with a Googlebot user agent, plus Lighthouse 13 (mobile emulation, Edge headless). Local run, fake public origin `https://www.tresbizz.example`. Not run against a live domain or Google Search Console: neither exists yet.

## Before and after

| | Before | After |
|---|---|---|
| `seo-audit.mjs` checks passed | 113 / 154 (41 failures) | **151 / 154** (the 3 left are an HTML-size performance threshold, see the performance report) |
| Lighthouse SEO, home / listing / product | 100 / 100 / **91** | **100 / 100 / 100** (3-run medians; product page also 100 with a crawler UA) |
| Canonical URL | none on home, listings, categories, publishers, help, terms | self-referencing absolute canonical on every public page; filtered/sorted/searched listings point to the landing page |
| Open Graph / Twitter | products only | every page (site defaults in `src/app/layout.tsx`, overridden per page) |
| JSON-LD | `Product` only | `Product` + `BreadcrumbList` (products), `BreadcrumbList` (publishers), `Organization` + `WebSite` with a working `SearchAction` (home) |
| Private pages | `/account`, `/admin` only | `noindex` header **and** meta on login, register, forgot/reset password, verify email, account, checkout, wishlist, compare, `/api/*`, `/dev/*`; 404 page `noindex` |
| Meta descriptions | product ones up to 200 chars, none on lists/publishers | 50-170 chars on every public page (`metaDescription()` cuts at a word) |

## What changed (all unit-tested in `src/lib/seo.test.ts`, 8 tests)

* `src/lib/seo.ts`: `metaDescription`, `breadcrumbJsonLd`, `organizationJsonLd` (only owner-entered facts; no address/logo invented), `websiteJsonLd`, `listingSeo` (indexing rules: `/products`, a category, subcategory, publisher and numbered pages are indexable landing pages; `q`, facet filters and non-default sort are `noindex,follow` with canonical to the landing page).
* Dynamic `generateMetadata` for `/products` (category title/description/canonical/robots) and `/publishers/[slug]`; product metadata now uses the shared description helper.
* `next.config.ts`: `X-Robots-Tag` on private paths; `htmlLimitedBots` = Next's crawler list **plus Googlebot** (see finding F1).
* Layout fallbacks reserve a full viewport (cold-load CLS fix, see performance report).

## Findings

* **F1 (fixed): metadata streamed into `<body>`.** With Cache Components, dynamic `generateMetadata` is sent in `<body>` for ordinary user agents; Next serves `<head>` metadata only to a built-in crawler list that excludes Googlebot. Lighthouse (plain Chrome UA) therefore scored the product page 91 (`meta-description` missing), and Google's first, non-rendered pass would miss the canonical/noindex. Fix: add Googlebot to `htmlLimitedBots`. **Rejected alternative, measured:** forcing `<head>` metadata for every visitor (`/.*/`) raised the home page Lighthouse Speed Index from 1.3 s to 8.4 s.
* **Caveat (open):** a local Lighthouse run with a plain Chrome UA still reports 91 on the three dynamic page types, because metadata is in `<body>` for that UA. Search engines and PageSpeed Insights send a crawler/Lighthouse UA and get 100. Fully removing the caveat needs build-time slugs (`generateStaticParams`), which the project avoids on purpose (build needs no database).
* **Sitemap** (`/sitemap.xml`): 8 static pages + every visible product and publisher, absolute URLs, no duplicates, no private URLs, first 80 URLs answer 200. Missing: `lastmod`, category landing pages (`/products?category=`). Recommended, not done (needs `updatedAt` plumbing).
* **robots.txt**: disallows `/admin`, `/api/`, `/account`, `/checkout`, `/reset-password`, `/verify-email`. Login/register/wishlist/compare are deliberately **not** disallowed so crawlers can read their `noindex`.
* **Fixture products appear in the sitemap on my scratch database only** (they are test data I created); the app hides test fixtures in production (`hideTestFixtures`).
* **Search Console readiness:** sitemap URL is in robots.txt. Owner steps: verify the domain (DNS TXT), submit the sitemap, set `NEXT_PUBLIC_SITE_URL` to the real origin (canonicals and sitemap use it; if unset, sitemap falls back to localhost).
* **Reference-only products:** JSON-LD never claims an `Offer` for them (existing rule, test-covered).
* **Core Web Vitals:** see `LICENSEHUB_PERFORMANCE_REPORT.md`.

## Not verified

Real-domain crawl, Search Console, rich-results validation (Google's tool needs a public URL), hreflang (single locale en-GB), image sitemap, product images (most reference products have none; share cards fall back to site title).

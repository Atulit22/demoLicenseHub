# Catalogue data and import pipeline

**JSON = source / import / reference data. PostgreSQL = the runtime source of truth.**

`data/catalogue/approved/*.json` is the reproducible reference catalogue written by `npm run catalogue:reference` (scripts/build-reference-catalogue.ts): real products, no prices, nothing purchasable, every record sourced. It is seed, import, review and test data. `npm run db:seed` copies it into PostgreSQL; the storefront (listing, search, filters, sorting, pagination, product pages, relations, navigation) then reads **only PostgreSQL** through `src/server/repositories/storefrontCatalogue.ts`, so an administrator's change is visible at once. There is no JSON fallback (a test enforces it). `src/data/sample-*` is test-fixture data only. Nothing in `staging/` is ever served.

The flow:

```
authorised source (file, feed export, saved pages)
  -> local copy                                       keep it in the repo or an artifact store
  -> PARSER      csv / json / xml / html -> RawRecord[]     scripts/catalogue/parsers/*
  -> NORMALIZER  RawRecord -> CatalogueProduct              normalize.ts, fields.ts
  -> VALIDATOR   errors reject, warnings flag               validate.ts
  -> PIPELINE    dedupe, ids, pinned slugs, relations       pipeline.ts, slugmap.ts
  -> data/catalogue/staging/*.json                          npm run catalogue:import   (git-ignored)
  -> DIFF        staged vs approved                         npm run catalogue:diff
  -> human review of the report and the diff
  -> data/catalogue/approved/*.json                         npm run catalogue:approve -- --yes   (reviewed source of record)
  -> PostgreSQL                                             npm run db:seed   (fill-only for existing rows; --refresh for reference rows)
  -> repository (src/lib/catalogue/ + storefrontCatalogue.ts) -> pages
```

## Commands

```
npm run catalogue:import -- --source <file|dir> --website "<name>" --price-basis net|gross
                            [--vat-rate-bps 2000] [--format auto|json|csv|xml|html] [--mapping m.json]
                            [--rename-slug <id>=<slug>] [--images-authorized] [--strict] [--dry-run]
npm run catalogue:diff                      # what approving would change; exit 1 if it cannot be approved
npm run catalogue:approve [-- --remove id,id] [-- --yes]    # dry run unless --yes
npm run catalogue:validate [-- <dir>]       # staged or approved directory
npm run catalogue:test                      # importer + storefront data-layer tests (node:test)
```

The importer reads local files only: no network requests, no writes to `src/`.

## The model

`src/types/catalogue.ts` is the contract. `Product` (stored) -> `ProductView` (cards; the only shape that
crosses to the browser) and `ProductDetail` (product page). The importer stages a richer
`CatalogueProduct`; `scripts/catalogue/adapter.ts` is the single conversion to `Product`.

- **Identity.** `id` is stable and never reused (`prd_` + hash of the source id; without a source id,
  of the uniqueness key). `sku` is separate. Browser storage holds the id.
- **Variants.** Every purchasable variant is its own `Product` with its own id, sku and slug, grouped
  by `familyId` (equal to `id` for a standalone product). Offers / `variants` arrays inside a source
  record, and flat rows sharing a group id (`item_group_id`, `familyId`, `parentId`...), become family
  members. `ProductDetail.variants` lists the siblings for a future variant picker. This keeps the
  basket, wishlist and compare stores unchanged: one id string per item.
- **Pricing.** `priceCents` is the current selling price, EUR, integer cents, **excluding VAT** (the
  basket adds VAT on top). `listPriceCents > priceCents` means a sale. `grossPriceCents` keeps the
  source's VAT-inclusive figure. `vatClass` is standard / reduced / zero / unknown; the rate for a
  class is a business decision that belongs in `src/lib/vat.ts`, not in catalogue data. The importer
  requires `--price-basis`: gross prices are converted with the stated `--vat-rate-bps`.
- **Availability.** `in-stock | low-stock | out-of-stock | unavailable | unknown` plus an optional
  count. `canPurchase()` in `src/lib/format.ts` is the one rule the basket uses: only in-stock and
  low-stock can be added. Unknown is not sold.
- **Unknown is representable.** `licenceType`, `region`, `termMonths`, `devices`, `users` may be
  `null`; the UI prints "Not specified". Nothing is defaulted.
- **Content belongs to the product:** short / long description, features, included, requirements
  (general / minimum / recommended), activation, platforms. The per-category boilerplate in
  `sample-details.ts` is copied onto sample products by `sample-adapter.ts` and is read nowhere else.
- **Images.** `url` (provenance), `localPath` (hosted under `public/`), `alt`, `rights`, `rightsRef`.
  The storefront renders an image only if `rights === "authorized"` **and** it has a `localPath`;
  otherwise the deterministic category artwork is used. The importer never downloads images.
- **Relations.** `related`, `recommended`, `bundles`, `upgrades` hold product ids. The importer
  resolves the source's ids / skus to ours and reports the ones it cannot resolve.
- **Provenance.** `source: { name, id, url, importedAt }`. Not sent to the browser.

## Stable URLs

A slug is decided once and pinned to the product id in `slug-map.json` (`{ id: { slug, aliases } }`).
Renaming a product in the source, adding a similarly named one, or reordering the file never changes
an existing slug; new colliding slugs get `-<6 hex>` from the id. A deliberate change:
`--rename-slug <id>=<new-slug>` keeps the old slug as an alias. Aliases redirect permanently
(`next.config.ts` for known aliases, plus a fallback in the product page). Slugs and aliases are
reserved forever; the approve step refuses a slug change that drops the old slug.

## Review and approval

`catalogue:diff` reports new products, changed products (price / availability / other information),
and products missing from the source. Missing products are **never** removed automatically; use
`catalogue:approve --remove <id>`. Quantity counts and `importedAt` are not treated as changes.
Staged products that lack a price, publisher or category are listed as not approvable and left out.
A merged catalogue that the storefront could not serve (bad references, duplicate slugs) is refused.

## What the browser receives

Browser storage keeps ids only. `BasketProvider`, `WishlistProvider` and `CompareProvider` resolve
them through `GET /api/catalogue/lookup?ids=...` (max 100 ids, validated) with a shared client cache
(`src/lib/useProductLookup.ts`). A failed lookup never prunes anything; it retries. The home page sends
a bounded showcase and licence-finder pool; `/products` is paginated (24 per page, `?page=`).
Client code imports display helpers from `@/lib/format`, never from `@/lib/catalogue` (a test enforces it).

## The runtime repository

`src/lib/catalogue/source.ts` returns `createStorefrontRepository(getDb())`; the pages, the lookup endpoint and navigation only call the async facade in `src/lib/catalogue/index.ts`. The in-memory repository (`createInMemoryRepository`) is the reference implementation: tests and `storefront.integration.ts` check that the database repository agrees with it on every query shape. A page costs a constant number of queries (count, one filter/collapse/sort/LIMIT statement, one hydrate with joins, one licence-stock query), however large the catalogue is.

Visible to customers: reference listings that are `active` or `inactive`, and `active` commercial products (draft, pending review and discontinued are hidden). Orderable: only under `orderability()` (commerce/variant.ts): commercial + active + resale authorised + a LicenseHub selling price + in-stock/low-stock. Everything else reads "Not yet available to order".

Development needs a database: `npm run db:dev` starts a local one (embedded PostgreSQL in `.dev-db`, migrated and seeded) and prints `DATABASE_URL`; `next dev` needs it. `next build` does not: catalogue reads wait for the request (`io()` in `src/lib/catalogue/index.ts`), and at runtime they are cached and expired by administrator changes.

## Deployment note

The storefront needs `DATABASE_URL` at runtime (and migrations applied: `npm run db:migrate`). Nothing reads `data/catalogue/` at runtime, so no file tracing is needed. Product slug aliases are not in `next.config.ts`: the product page redirects permanently from an alias (a `ProductSlugAlias` row) to the current slug.

## Storefront behaviour for product families

- Listings, the home page and navigation show **one card per `familyId`**: the cheapest purchasable
  variant, priced "From â‚¬X" with "N options" and a "Choose option" link instead of a quick add.
  Products without a shared `familyId` are never merged, however alike their names.
- The product page offers a variant picker built from the family's members. Only dimensions on which
  members actually differ appear (licence type, duration, devices, users, region, platform). Each option
  links to that variant's own URL, so the selection is a deep link and the basket always receives that
  variant's own id.

## Testing with another catalogue

`CATALOGUE_APPROVED_DIR=<dir>` points the importer, the seed and the tests at a different approved catalogue directory. Unit tests serve the JSON from memory via `setCatalogueRepository()`.

## Category template: Windows (and how to add the next category)

`windows` is a catalogue category (`operating-systems` keeps Windows Server) with subcategories `windows-11`, `windows-10`,
`windows-8`, `windows-7`. It is defined in `scripts/catalogue/reference/windows.ts` as `{ windowsCategory, windowsSpecs }`
and merged by `scripts/build-reference-catalogue.ts`. 18 reference records, 17 families, all `not orderable`.

To add Office, Antivirus, VPN, ... create `scripts/catalogue/reference/<name>.ts` exporting a category (with subcategories) and
`Spec[]`, then add them to the builder; or import supplier data through the importer (which now accepts optional `edition`
and `kind`). Then add the nav entry's `categoryLinks` hrefs in `src/lib/navigation.config.ts`
(`/products?category=<slug>&subcategory=<slug>`). Category pages, filters, sorting, search, product pages, artwork
(`data-cat` in `globals.css`, `ProductBoxArt`, `CategoryIcon`) and the mega menu are otherwise data-driven.

New fields on `Product`: `edition` (e.g. "Pro"), `kind` (`licence | upgrade | bundle`). `architecture` is now filled where the listing states it.
Reference vs commercial: `isOrderable()` in `src/lib/format.ts` is the single rule (a LicenseHub-basis price AND in-stock/low-stock).
A record claiming stock without such a price is displayed as "Not yet available to order" and cannot be added to the basket.
Prices sort on LicenseHub selling prices only; a `publisher-reference` price never counts.

Query parameters added: `edition`, `architecture`, `availability=orderable|reference`; sorts `relevance` (default when `q` is set) and `availability`.
Filters appear only when they can narrow the list (>= 2 values within the selected category).

Sources for the Windows records: product identities (which editions/upgrades/bundles exist) come from the product names listed in the task brief
for the public reference store (reference only, nothing copied: no prices, stock, reviews, images or wording; the site returned 403 to automated
fetches, which was not worked around). Requirements are Microsoft's published minimums; end-of-support dates are Microsoft's public lifecycle dates.

### Provenance

`Product.source` is the **identity** source. `Product.provenance` (stored in `ProductVariant.provenance`) records the other groups: `identity`, `requirements`, `commercial`, `images`, each `{ source, url, verified, checkedAt, note }`. Windows identity is the reference store's public listing (not verified, not a supply source). Windows 10 requirements are verified against Microsoft's page (2026-10-27); Windows 7 processor/RAM/disk likewise (its graphics line is omitted); Windows 11 requirements are carried over and marked unverified; Windows 8.1 has no verified source, so it records none. Commercial and image provenance are explicitly empty. Limitation: provenance is per group, not per field.

### Remaining static catalogue dependencies

None at runtime. The JSON remains for seeding, import, review and tests.

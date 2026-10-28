# Home page "Featured software" shelf

Code: `src/app/(store)/_home/HomeCatalogueShelf.tsx` (server), `src/components/home/CatalogueShelf.tsx` and `CatalogueShelfCard.tsx` (client), tab config in `src/lib/home/shelfTabs.ts`.

## Data
- One bounded `queryProducts` call per tab (12 families each), through the existing PostgreSQL storefront repository. Tabs are resolved against the category and publisher directories the page already loads, so a tab whose category or publisher does not exist (or has no products) is dropped. No JSON fallback.
- Tabs are config (`SHELF_TABS`). Adding Office, Microsoft 365, VPN etc. to the catalogue makes the tab appear with no code change.

## New Arrivals / Best Sellers (decision)
Not shown. The catalogue stores no release date and no sales/ranking data, and every current product is a reference product. When that data exists, add a tab whose source is a ranked query; until then the tabs use catalogue order and nothing is labelled as popular or new.

## Cards
- Price only from a LicenseHub selling price on an orderable product; reference price and discount only when `listPriceCents > priceCents`. Otherwise "Reference product / Not yet available to order" and a disabled Add.
- Add uses the storefront basket (`useBasket`), the same store as the product page. Families with several variants link to the product page ("Choose option").

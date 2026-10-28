# Catalogue test fixtures

**TEST FIXTURE DATA.** Fictional products used only to exercise the importer in
`scripts/catalogue/`. They are not MrKeyShop products, not real prices, and must never be
imported into the storefront catalogue.

| File | Proves |
| --- | --- |
| `sample-products.json` | alias mapping, cents conversion (`€24,99`, `1.299,00`, numbers), sale + list price, gallery images, category path split, HTML description, specifications, **same product with different device count is not a duplicate**, exact duplicate detection, rejection of a record with no publisher/category, schema.org record with two offers (becomes two products in one family) |
| `sample-products.csv` | semicolon CSV, quoted fields with `""` and `;`, EU decimals with a trailing currency code, missing image/description, unreadable price rejected |

Run: `npm run catalogue:test`

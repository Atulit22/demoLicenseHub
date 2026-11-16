# Storefront menus

The header menus (Windows, Office, Antivirus, ...) ship built in (`src/lib/navigation.config.ts`) and can be edited without a deployment in **Admin > Storefront menus** (`settings:manage`; `settings:read` to view).

* No saved menus = the built-in ones. Saving stores a validated copy in `NavigationOverride` (one row); **Restore built-in menus** deletes it.
* You can change names, order, sections, product slugs, links, the "View All" link and the promo product. Limits: 12 menus, 12 category links, 6 sections, 14 items per section.
* Every link must stay on this site (a path starting with a single `/`; `https://...`, `//host`, `javascript:` are refused). There is no field for price, stock or discount: products are named by slug and everything else comes from the catalogue, exactly as for the built-in menus. A slug the catalogue does not hold links to a search for its label.
* The value is validated on save **and** on every read; a stored value that no longer validates is ignored and the built-in menus are used. A database problem also falls back to the built-in menus: the header never breaks a page.
* A saved change shows on the storefront within a minute (the shared catalogue cache is expired by the save). Each save and restore is in the audit log (`navigation.update`, `navigation.reset`).
* The editor is a JSON editor (structured, validated, with exact error messages), not a visual builder.

Tests: `src/lib/navigationConfig.test.ts`, `src/server/repositories/navigation.integration.ts`.

// Tabs of the home page product shelf. Pure data: which products a tab lists is decided by the database, never here.
//
// A tab is a rule over the catalogue taxonomy (category / subcategory / publisher slugs) or over two product
// facts: when it was added ("New Arrivals") and the administrator's "Best seller" flag ("Best Sellers"). No product
// is named anywhere, so an administrator who files a product under the right category (or ticks "Best seller")
// sees it appear without a code change. A tab whose category holds no products yet stays visible and shows an empty
// state; the day an administrator creates that category (e.g. slug "antivirus") and files products in it, it fills.

import type { ShelfSpec } from "@/types/catalogue";

export interface ShelfTabDefinition {
  id: string;
  label: string;
  spec: ShelfSpec;
  /** Listing page that shows the whole tab. Only set where the target is known to exist; otherwise the tab links to a search. */
  href: string;
}

export const SHELF_TABS: readonly ShelfTabDefinition[] = [
  { id: "new-arrivals", label: "New Arrivals", spec: { order: "newest" }, href: "/products" },
  { id: "best-sellers", label: "Best Sellers", spec: { bestSeller: true, order: "curated" }, href: "/products" },
  { id: "operating-systems", label: "Operating Systems", spec: { any: [{ category: "operating-systems" }, { category: "windows" }], order: "curated" }, href: "/products?category=operating-systems" },
  { id: "microsoft-office", label: "Microsoft Office", spec: { any: [{ publisher: "microsoft", category: "productivity" }], order: "curated" }, href: "/products?publisher=microsoft&category=productivity" },
  { id: "autodesk", label: "Autodesk", spec: { any: [{ publisher: "autodesk" }], order: "curated" }, href: "/products?publisher=autodesk" },
  { id: "antivirus", label: "Antivirus", spec: { any: [{ category: "antivirus" }, { category: "security" }], order: "curated" }, href: "/products?q=antivirus" },
  { id: "utility", label: "Utility", spec: { any: [{ category: "utility" }, { category: "utilities" }], order: "curated" }, href: "/products?q=utility" },
  { id: "server", label: "Server", spec: { any: [{ category: "server" }, { subcategory: "windows-server" }], order: "curated" }, href: "/products?q=server" },
];

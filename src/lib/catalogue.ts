// Catalogue access and display helpers. The only module that touches the sample data source;
// swap the implementation for a database later without changing any component.

import { categories, products, publishers } from "@/data/sample-catalogue";
import { categoryDetails, featuresBySlug } from "@/data/sample-details";
import { filterProducts } from "./filterProducts";
import {
  LICENCE_TYPES,
  REGIONS,
  SORTS,
  type CatalogueQuery,
  type LicenceType,
  type BasketProduct,
  type ProductDetail,
  type ProductView,
  type PublisherEntry,
  type DirectoryEntry,
  type Region,
  type Sort,
} from "@/types/catalogue";

// Display helpers live in lib/format.ts (pure, client-safe); re-exported so imports keep working.
export { LICENCE_TYPE_LABEL, LOW_STOCK_THRESHOLD, SORT_LABEL, describeTerm, describeUsage, formatPrice, stockLevel } from "./format";
export type { StockLevel } from "./format";

// ---------- queries ----------

const publisherBySlug = new Map(publishers.map((p) => [p.slug, p]));
const categoryBySlug = new Map(categories.map((c) => [c.slug, c]));

const toView = (p: (typeof products)[number]): ProductView => {
  const publisher = publisherBySlug.get(p.publisher)!;
  const category = categoryBySlug.get(p.category)!;
  return {
    ...p,
    publisher: { slug: publisher.slug, name: publisher.name },
    category: { slug: category.slug, name: category.name },
  };
};

const byName = (a: ProductView, b: ProductView) => a.name.localeCompare(b.name);
const SORTERS: Record<Sort, (a: ProductView, b: ProductView) => number> = {
  featured: (a, b) => Number(!!b.featured) - Number(!!a.featured),
  "name-asc": byName,
  "brand-asc": (a, b) => a.publisher.name.localeCompare(b.publisher.name) || byName(a, b),
  "price-asc": (a, b) => a.priceCents - b.priceCents || byName(a, b),
  "price-desc": (a, b) => b.priceCents - a.priceCents || byName(a, b),
};

/** /products: translate the URL query into the shared filter, then sort. */
export function queryProducts(q: CatalogueQuery): ProductView[] {
  return filterProducts(products.map(toView), {
    q: q.q,
    publishers: q.publisher ? [q.publisher] : undefined,
    categories: q.category ? [q.category] : undefined,
    regions: q.region ? [q.region] : undefined,
    types: q.type ? [q.type] : undefined,
  }).sort(SORTERS[q.sort]);
}

/** Every product as a card view; the wishlist page joins its saved slugs to this. */
export const getAllProducts = (): ProductView[] => products.map(toView);

export function getFeaturedProducts(limit = 6): ProductView[] {
  return products
    .filter((p) => p.featured)
    .slice(0, limit)
    .map((p) => ({ ...toView(p), features: featuresBySlug[p.slug] }));
}

export const getPublisherOptions = () => publishers.map(({ slug, name }) => ({ slug, name }));
export const getCategoryOptions = () => categories.map(({ slug, name }) => ({ slug, name }));

export function getCategoryEntries(): DirectoryEntry[] {
  return categories.map((c) => ({ ...c, productCount: products.filter((p) => p.category === c.slug).length }));
}

export function getPublisherEntries(): PublisherEntry[] {
  return publishers.map((pub) => {
    const mine = products.filter((p) => p.publisher === pub.slug);
    const cats = [...new Set(mine.map((p) => categoryBySlug.get(p.category)!.name))];
    return { ...pub, productCount: mine.length, categories: cats };
  });
}

// ---------- URL contract: /products?q=&publisher=&category=&region=&type=&sort= ----------

type RawParams = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;
const oneOf = <T extends string>(allowed: readonly T[], v: string | undefined) =>
  allowed.find((a) => a.toLowerCase() === v?.toLowerCase());

export function parseQuery(params: RawParams): CatalogueQuery {
  const publisher = first(params.publisher)?.toLowerCase();
  const category = first(params.category)?.toLowerCase();
  return {
    q: first(params.q)?.slice(0, 80),
    publisher: publisher && publisherBySlug.has(publisher) ? publisher : undefined,
    category: category && categoryBySlug.has(category) ? category : undefined,
    region: oneOf<Region>(REGIONS, first(params.region)),
    type: oneOf<LicenceType>(LICENCE_TYPES, first(params.type)),
    sort: oneOf<Sort>(SORTS, first(params.sort)) ?? "featured",
  };
}

// ---------- product detail ----------

export function getProductSlugs(): string[] {
  return products.map((p) => p.slug);
}

export function getProductBySlug(slug: string): ProductDetail | null {
  const product = products.find((p) => p.slug === slug);
  if (!product) return null;
  const defaults = categoryDetails[product.category] ?? { included: [], requirements: [] };
  return {
    ...toView(product),
    features: featuresBySlug[slug] ?? [],
    included: defaults.included,
    requirements: defaults.requirements,
  };
}

export function getLicenceTypeCounts(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const p of products) counts[p.licenceType] = (counts[p.licenceType] ?? 0) + 1;
  return counts;
}

// ---------- basket ----------

export function getBasketProducts(): BasketProduct[] {
  return products.map((p) => ({
    id: p.slug,
    slug: p.slug,
    name: p.name,
    publisher: publisherBySlug.get(p.publisher)!.name,
    category: p.category,
    priceCents: p.priceCents,
    inStock: p.stock > 0,
  }));
}

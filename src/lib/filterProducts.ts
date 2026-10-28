import { isOrderable } from "@/lib/format";
import type { AvailabilityFilter, LicenceType, ProductView, Region } from "@/types/catalogue";

/**
 * The catalogue's one definition of filtering, used by /products (via queryProducts) and by the
 * home-page licence finder. Pure and UI-independent.
 *
 * Semantics: within one facet any value may match (EU or UK); across facets every facet must
 * match (region AND licence type). An empty or missing facet places no restriction.
 */
export interface ProductFilter {
  q?: string;
  publishers?: readonly string[];
  categories?: readonly string[];
  subcategories?: readonly string[];
  platforms?: readonly string[];
  editions?: readonly string[];
  architectures?: readonly string[];
  availability?: AvailabilityFilter;
  regions?: readonly Region[];
  types?: readonly LicenceType[];
}

// A product whose value is unknown (null) matches no explicit selection, but is never hidden by an empty one.
const matches = <T,>(selected: readonly T[] | undefined, value: T | null) => !selected || selected.length === 0 || (value !== null && selected.includes(value));

const tokens = (q: string | undefined) => (q ?? "").toLowerCase().split(/[\s,]+/).filter(Boolean);

/** What a search token is matched against: identity first (name, edition, SKU), then context. */
const identityText = (p: ProductView) => `${p.name} ${p.variantLabel ?? ""} ${p.edition ?? ""} ${p.sku ?? ""} ${p.architecture ?? ""}`.toLowerCase();
const contextText = (p: ProductView) => `${p.publisher.name} ${p.category.name} ${p.subcategory?.name ?? ""} ${p.platforms.join(" ")} ${p.kind}`.toLowerCase();
const bodyText = (p: ProductView) => (p.description ?? "").toLowerCase();

/** Every whitespace-separated term must appear somewhere ("pro windows 11" finds Windows 11 Pro). */
const matchesQuery = (p: ProductView, terms: string[]) => {
  if (terms.length === 0) return true;
  const hay = `${identityText(p)} ${contextText(p)} ${bodyText(p)}`;
  return terms.every((t) => hay.includes(t));
};

/** Higher = more relevant. Identity matches outweigh context, which outweighs description text. */
export function searchScore(p: ProductView, q: string | undefined): number {
  const terms = tokens(q);
  if (terms.length === 0) return 0;
  const id = identityText(p);
  const ctx = contextText(p);
  const phrase = terms.join(" ");
  let score = id.includes(phrase) ? 10 : 0;
  for (const t of terms) score += id.includes(t) ? 3 : ctx.includes(t) ? 1 : 0.2;
  if (p.name.toLowerCase().startsWith(phrase)) score += 5;
  return score;
}

export function filterProducts(products: readonly ProductView[], f: ProductFilter): ProductView[] {
  const terms = tokens(f.q);
  return products.filter(
    (p) =>
      matches(f.publishers, p.publisher.slug) &&
      matches(f.categories, p.category.slug) &&
      matches(f.subcategories, p.subcategory?.slug ?? null) &&
      (!f.platforms?.length || p.platforms.some((x) => f.platforms!.includes(x))) &&
      matches(f.editions, p.edition) &&
      matches(f.architectures, p.architecture) &&
      (!f.availability || (f.availability === "orderable") === isOrderable(p)) &&
      matches(f.regions, p.region) &&
      matches(f.types, p.licenceType) &&
      matchesQuery(p, terms),
  );
}

export function hasActiveFilter(f: ProductFilter): boolean {
  return Boolean(f.q || f.publishers?.length || f.categories?.length || f.subcategories?.length || f.platforms?.length || f.editions?.length || f.architectures?.length || f.availability || f.regions?.length || f.types?.length);
}

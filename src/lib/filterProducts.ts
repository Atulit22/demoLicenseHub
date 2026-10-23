import type { LicenceType, ProductView, Region } from "@/types/catalogue";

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
  regions?: readonly Region[];
  types?: readonly LicenceType[];
}

const matches = <T,>(selected: readonly T[] | undefined, value: T) => !selected || selected.length === 0 || selected.includes(value);

export function filterProducts(products: readonly ProductView[], f: ProductFilter): ProductView[] {
  const needle = f.q?.trim().toLowerCase();
  return products.filter(
    (p) =>
      matches(f.publishers, p.publisher.slug) &&
      matches(f.categories, p.category.slug) &&
      matches(f.regions, p.region) &&
      matches(f.types, p.licenceType) &&
      (!needle || `${p.name} ${p.description} ${p.publisher.name} ${p.category.name}`.toLowerCase().includes(needle)),
  );
}

export function hasActiveFilter(f: ProductFilter): boolean {
  return Boolean(f.q || f.publishers?.length || f.categories?.length || f.regions?.length || f.types?.length);
}

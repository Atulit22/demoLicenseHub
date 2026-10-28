// Catalogue access for pages, route handlers and navigation. SERVER-ONLY: client components must
// import display helpers from "@/lib/format" and data from the lookup endpoint, never from here
// (a test enforces this). Every function is async so a database can replace the JSON source later.

import type { CatalogueQuery, ShelfSpec } from "@/types/catalogue";
import { getRepository } from "./source";

export { parseQuery, queryToSearch } from "./query";
export { PAGE_SIZE, pageWindow } from "./pagination";

const repo = () => getRepository();

export const queryProducts = (q: CatalogueQuery) => repo().queryProducts(q);
export const getProductsByIds = (ids: readonly string[]) => repo().getProductsByIds(ids);
export const getProductsBySlugs = (slugs: readonly string[]) => repo().getProductsBySlugs(slugs);
export const resolveProductSlug = (slug: string) => repo().resolveSlug(slug);
export const getFeaturedProducts = (limit = 6) => repo().getFeatured(limit);
export const getShowcaseProducts = (perCategory = 5, maxCategories = 8) => repo().getShowcase(perCategory, maxCategories);
export const getFinderPool = (rows = 4) => repo().getFinderPool(rows);
export const getTopProductsByCategory = (categorySlug: string, limit: number) => repo().getTopByCategory(categorySlug, limit);
export const getShelfProducts = (spec: ShelfSpec, limit: number) => repo().getShelf(spec, limit);
export const getDeals = (limit = 6) => repo().getDeals(limit);
export const getCategoryEntries = () => repo().getCategoryEntries();
export const getPublisherEntries = () => repo().getPublisherEntries();
export const getLicenceTypeCounts = () => repo().getLicenceTypeCounts();
export const getFilterFacets = (scope?: { category?: string }) => repo().getFilterFacets(scope);
export const getCategoryDetail = (slug: string) => repo().getCategoryDetail(slug);
export const getTotalCount = () => repo().getTotalCount();
export const getStaticProductSlugs = (limit = 100) => repo().getStaticSlugs(limit);

export const getCategoryOptions = async () => (await repo().getCategoryEntries()).map(({ slug, name }) => ({ slug, name }));
export const getPublisherOptions = async () => (await repo().getPublisherEntries()).map(({ slug, name }) => ({ slug, name }));

// Catalogue access for pages, route handlers and navigation. SERVER-ONLY: client components must
// import display helpers from "@/lib/format" and data from the lookup endpoint, never from here
// (a test enforces this).
//
// Every read goes through `read()`:
//   1. `await io()` first. During `next build` this suspends, so the catalogue is never read at build time: the
//      build needs no database (or DATABASE_URL), and the pages that show catalogue data stream it per request.
//   2. Inside the Next runtime, the result comes from a shared "use cache" entry tagged CATALOGUE_TAG, so visitors
//      share one database read per query instead of one each. Administrator writes expire the tag
//      (invalidateCatalogue, called by route() after every successful admin mutation); anything else that changes
//      the catalogue (seed / import scripts, orders changing stock) shows within the "minutes" profile.
//   3. Outside the Next runtime (node --test) and when a test repository is injected, the repository is called
//      directly: cacheTag / cacheLife only exist under Next.

import { cacheLife, cacheTag, io, revalidateTag } from "next/cache";
import type { CatalogueQuery, ShelfSpec } from "@/types/catalogue";
import type { CatalogueRepository } from "./repository";
import { getRepository, hasRepositoryOverride } from "./source";

export { parseQuery, queryToSearch } from "./query";
export { PAGE_SIZE, pageWindow } from "./pagination";

export const CATALOGUE_TAG = "catalogue";

type Repo = CatalogueRepository;
type Method = keyof Repo;
type Result<M extends Method> = Awaited<ReturnType<Repo[M]>>;

const call = <M extends Method>(method: M, args: Parameters<Repo[M]>): Promise<Result<M>> =>
  (getRepository()[method] as (...a: Parameters<Repo[M]>) => Promise<Result<M>>)(...args);

async function cachedRead<M extends Method>(method: M, args: Parameters<Repo[M]>): Promise<Result<M>> {
  "use cache";
  cacheLife("minutes");
  cacheTag(CATALOGUE_TAG);
  return call(method, args);
}

async function read<M extends Method>(method: M, ...args: Parameters<Repo[M]>): Promise<Result<M>> {
  if (hasRepositoryOverride() || !process.env.NEXT_RUNTIME) return call(method, args);
  await io();
  return cachedRead(method, args);
}

/** Expires every cached catalogue read. Route handlers only; a no-op outside the Next runtime (tests). */
export function invalidateCatalogue(): void {
  if (!process.env.NEXT_RUNTIME) return;
  revalidateTag(CATALOGUE_TAG, { expire: 0 });
}

export const queryProducts = (q: CatalogueQuery) => read("queryProducts", q);
export const getProductsByIds = (ids: readonly string[]) => read("getProductsByIds", ids);
export const getProductsBySlugs = (slugs: readonly string[]) => read("getProductsBySlugs", slugs);
export const resolveProductSlug = (slug: string) => read("resolveSlug", slug);
export const getFeaturedProducts = (limit = 6) => read("getFeatured", limit);
export const getShowcaseProducts = (perCategory = 5, maxCategories = 8) => read("getShowcase", perCategory, maxCategories);
export const getFinderPool = (rows = 4) => read("getFinderPool", rows);
export const getTopProductsByCategory = (categorySlug: string, limit: number) => read("getTopByCategory", categorySlug, limit);
export const getShelfProducts = (spec: ShelfSpec, limit: number) => read("getShelf", spec, limit);
export const getDeals = (limit = 6) => read("getDeals", limit);
export const getCategoryEntries = () => read("getCategoryEntries");
export const getPublisherEntries = () => read("getPublisherEntries");
export const getLicenceTypeCounts = () => read("getLicenceTypeCounts");
export const getFilterFacets = (scope?: { category?: string }) => read("getFilterFacets", scope);
export const getCategoryDetail = (slug: string) => read("getCategoryDetail", slug);
export const getTotalCount = () => read("getTotalCount");
export const getStaticProductSlugs = (limit = 100) => read("getStaticSlugs", limit);

export const getCategoryOptions = async () => (await getCategoryEntries()).map(({ slug, name }) => ({ slug, name }));
export const getPublisherOptions = async () => (await getPublisherEntries()).map(({ slug, name }) => ({ slug, name }));

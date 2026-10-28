// The catalogue's data-access boundary. Pages and the lookup endpoint talk to a CatalogueRepository
// and never to a file or a table. Today the only implementation holds validated JSON in memory; a
// database implementation can replace it without touching the UI because every method is async
// and returns plain view objects.

import { filterProducts, searchScore } from "@/lib/filterProducts";
import { comparePrice, isOrderable, sellingPrice } from "@/lib/format";
import type {
  CatalogueData,
  CatalogueQuery,
  CategoryDetail,
  DirectoryEntry,
  FilterFacets,
  Product,
  ProductDetail,
  ProductPage,
  ProductRelations,
  ProductView,
  PublisherEntry,
  ShelfSpec,
  Sort,
} from "@/types/catalogue";
import { LICENCE_TYPES, REGIONS } from "@/types/catalogue";
import { paginate } from "./pagination";
import { toDetail, toVariantSummary, toView, type Directories } from "./views";

export interface CatalogueRepository {
  queryProducts(q: CatalogueQuery): Promise<ProductPage>;
  /** Cards for the given stable ids, in request order. Unknown ids are omitted. */
  getProductsByIds(ids: readonly string[]): Promise<ProductView[]>;
  /** Resolves a current slug or a previous one. `redirectTo` is set when the slug was an alias. */
  /** Cards for current or previous slugs in ONE call (navigation), keyed by the slug asked for. Unknown slugs are omitted. */
  getProductsBySlugs(slugs: readonly string[]): Promise<Record<string, ProductView>>;
  resolveSlug(slug: string): Promise<{ product: ProductDetail; redirectTo: string | null } | null>;
  getFeatured(limit: number): Promise<ProductView[]>;
  /** Bounded set for the home showcase: featured plus the first few of each category. */
  getShowcase(perCategory: number, maxCategories: number): Promise<ProductView[]>;
  /** Bounded pool for the licence finder; exact for any filter because only `rows` results are shown. */
  getFinderPool(rows: number): Promise<ProductView[]>;
  getTopByCategory(categorySlug: string, limit: number): Promise<ProductView[]>;
  /** The products of one home shelf tab (see ShelfSpec), at most `limit`, one card per product. */
  getShelf(spec: ShelfSpec, limit: number): Promise<ProductView[]>;
  /** Products with a genuine reduction (list price above price), biggest percentage first. */
  getDeals(limit: number): Promise<ProductView[]>;
  getCategoryEntries(): Promise<DirectoryEntry[]>;
  /** One category with its subcategories and family counts; null for an unknown slug. */
  getCategoryDetail(slug: string): Promise<CategoryDetail | null>;
  getPublisherEntries(): Promise<PublisherEntry[]>;
  getLicenceTypeCounts(): Promise<Record<string, number>>;
  /** Facet values (region, type, platform, subcategory, edition, architecture...) that at least one product, within the category when given, has. */
  getFilterFacets(scope?: { category?: string }): Promise<FilterFacets>;
  getTotalCount(): Promise<number>;
  /** Slugs worth prerendering at build time (featured first); the rest render on demand. */
  getStaticSlugs(limit: number): Promise<string[]>;
}

const byName = (a: ProductView, b: ProductView) => a.name.localeCompare(b.name);
const AVAILABILITY_RANK: Record<string, number> = { "in-stock": 0, "low-stock": 1, "out-of-stock": 2, unavailable: 3, unknown: 4 };
// Prices compare on LicenseHub selling prices only; a publisher reference price never counts.
const price = (v: ProductView) => sellingPrice(v);
const SORTERS: Record<Sort, (a: ProductView, b: ProductView) => number> = {
  featured: (a, b) => Number(b.featured) - Number(a.featured),
  relevance: (a, b) => Number(b.featured) - Number(a.featured),
  availability: (a, b) => AVAILABILITY_RANK[a.availability.status] - AVAILABILITY_RANK[b.availability.status] || Number(b.featured) - Number(a.featured) || byName(a, b),
  "name-asc": byName,
  "brand-asc": (a, b) => a.publisher.name.localeCompare(b.publisher.name) || byName(a, b),
  "price-asc": (a, b) => comparePrice(price(a), price(b)) || byName(a, b),
  "price-desc": (a, b) => comparePrice(price(a), price(b), -1) || byName(a, b),
};

const RELATION_LIMIT = 8;
const VARIANT_LIMIT = 20;
const SUGGESTION_LIMIT = 4;

const purchasable = isOrderable;
const byPriceThenName = (a: ProductView, b: ProductView) => comparePrice(price(a), price(b)) || a.name.localeCompare(b.name);
const discountOf = (v: ProductView) => (v.priceCents !== null && v.listPriceCents && v.listPriceCents > v.priceCents ? 1 - v.priceCents / v.listPriceCents! : 0);

/**
 * Collapses views that share a familyId into one card that stands for the family: the cheapest
 * purchasable member (or the cheapest member if none can be bought), tagged with how many variants
 * there are and the "from" price. Order follows the first appearance of each family. Products without
 * a shared familyId are never merged, whatever their names look like.
 */
export function collapseFamilies(list: readonly ProductView[]): ProductView[] {
  const groups = new Map<string, ProductView[]>();
  for (const v of list) groups.set(v.familyId, [...(groups.get(v.familyId) ?? []), v]);
  const out: ProductView[] = [];
  for (const group of groups.values()) {
    if (group.length === 1) {
      out.push(group[0]);
      continue;
    }
    const pool = group.filter(purchasable);
    const rep = [...(pool.length ? pool : group)].sort(byPriceThenName)[0];
    out.push({ ...rep, family: { count: group.length, fromPriceCents: sellingPrice(rep) } });
  }
  return out;
}

/** Throws on data the storefront cannot serve safely, so a bad catalogue fails the build, not a customer. */
export function assertConsistent(data: CatalogueData): void {
  const publishers = new Set(data.publishers.map((p) => p.slug));
  const categories = new Map(data.categories.map((c) => [c.slug, c]));
  const ids = new Set<string>();
  const slugs = new Map<string, string>();
  for (const p of data.products) {
    const at = `product "${p.id}"`;
    if (!p.id || ids.has(p.id)) throw new Error(`${at}: id is missing or duplicated`);
    ids.add(p.id);
    if (!publishers.has(p.publisher)) throw new Error(`${at}: unknown publisher "${p.publisher}"`);
    const cat = categories.get(p.category);
    if (!cat) throw new Error(`${at}: unknown category "${p.category}"`);
    if (p.subcategory && !cat.subcategories?.some((s) => s.slug === p.subcategory)) throw new Error(`${at}: unknown subcategory "${p.subcategory}"`);
    if (p.priceCents !== null && (!Number.isInteger(p.priceCents) || p.priceCents < 0)) throw new Error(`${at}: priceCents must be null or a non-negative integer`);
    if ((p.priceCents === null) !== (p.priceBasis === null)) throw new Error(`${at}: priceBasis must be set exactly when a price is set`);
    for (const s of [p.slug, ...p.slugAliases]) {
      const owner = slugs.get(s);
      if (owner !== undefined && owner !== p.id) throw new Error(`${at}: slug "${s}" is already used by product "${owner}"`);
      slugs.set(s, p.id);
    }
  }
}

export function createInMemoryRepository(data: CatalogueData): CatalogueRepository {
  assertConsistent(data);

  const publisherBy = new Map(data.publishers.map((p) => [p.slug, p]));
  const categoryBy = new Map(data.categories.map((c) => [c.slug, c]));
  const directories: Directories = { publisher: (s) => publisherBy.get(s)!, category: (s) => categoryBy.get(s)! };

  const productBySlug = new Map<string, Product>();
  const productByAlias = new Map<string, Product>();
  const family = new Map<string, Product[]>();
  for (const p of data.products) {
    productBySlug.set(p.slug, p);
    for (const a of p.slugAliases) productByAlias.set(a, p);
    family.set(p.familyId, [...(family.get(p.familyId) ?? []), p]);
  }

  // Views are immutable, so build them once.
  const views = data.products.map((p) => toView(p, directories));
  const viewById = new Map(views.map((v) => [v.id, v]));
  const productById = new Map(data.products.map((p) => [p.id, p]));

  const countBy = (key: "publisher" | "category", slug: string) => data.products.filter((p) => p[key] === slug).length;

  const resolveRelations = (p: Product): ProductDetail["relations"] => {
    const out = {} as ProductDetail["relations"];
    for (const kind of Object.keys(p.relations) as (keyof ProductRelations)[]) {
      const seen = new Set<string>([p.id]);
      out[kind] = p.relations[kind].flatMap((id) => {
        const v = viewById.get(id);
        if (!v || seen.has(id)) return [];
        seen.add(id);
        return [v];
      }).slice(0, RELATION_LIMIT);
    }
    return out;
  };

  const variantsOf = (p: Product): ProductDetail["variants"] =>
    (family.get(p.familyId) ?? [])
      .filter((v) => v.id !== p.id)
      .sort((a, b) => comparePrice(a.priceCents, b.priceCents) || a.name.localeCompare(b.name))
      .slice(0, VARIANT_LIMIT)
      .map(toVariantSummary);

  const suggestionsOf = (p: Product): ProductDetail["suggestions"] => {
    const excluded = new Set<string>([p.id, ...(family.get(p.familyId) ?? []).map((m) => m.id), ...Object.values(p.relations).flat()]);
    const rank = (a: ProductView, b: ProductView) => Number(b.featured) - Number(a.featured) || byName(a, b);
    const pick = (candidates: ProductView[]) => collapseFamilies(candidates.filter((v) => !excluded.has(v.id) && purchasable(v))).slice(0, SUGGESTION_LIMIT);
    // Same subcategory first, then the rest of the category; ties broken by the featured flag, then name.
    const sameCategory = views.filter((v) => v.category.slug === p.category);
    const sub = p.subcategory ? sameCategory.filter((v) => productById.get(v.id)?.subcategory === p.subcategory) : [];
    const similar = pick([...sub].sort(rank).concat(sameCategory.filter((v) => !sub.includes(v)).sort(rank)));
    similar.forEach((v) => excluded.add(v.id));
    const samePublisher = pick(views.filter((v) => v.publisher.slug === p.publisher).sort(rank));
    return { similar, samePublisher };
  };

  return {
    async queryProducts(q) {
      // Unknown publisher / category in the URL are ignored, as they always were.
      const normalised: CatalogueQuery = {
        ...q,
        publisher: q.publisher && publisherBy.has(q.publisher) ? q.publisher : undefined,
        category: q.category && categoryBy.has(q.category) ? q.category : undefined,
      };
      // A subcategory only applies inside its own category (or when none is selected); an unknown platform is dropped.
      const subOwner = data.categories.find((c) => c.subcategories?.some((s) => s.slug === q.subcategory));
      normalised.subcategory = q.subcategory && subOwner && (!normalised.category || normalised.category === subOwner.slug) ? q.subcategory : undefined;
      normalised.edition = q.edition && data.products.some((p) => p.edition === q.edition) ? q.edition : undefined;
      normalised.architecture = q.architecture && data.products.some((p) => p.architecture === q.architecture) ? q.architecture : undefined;
      normalised.platform = q.platform && data.products.some((p) => p.platforms.includes(q.platform!)) ? q.platform : undefined;
      const matches = filterProducts(views, {
        q: normalised.q,
        publishers: normalised.publisher ? [normalised.publisher] : undefined,
        categories: normalised.category ? [normalised.category] : undefined,
        subcategories: normalised.subcategory ? [normalised.subcategory] : undefined,
        platforms: normalised.platform ? [normalised.platform] : undefined,
        editions: normalised.edition ? [normalised.edition] : undefined,
        architectures: normalised.architecture ? [normalised.architecture] : undefined,
        availability: normalised.availability,
        regions: normalised.region ? [normalised.region] : undefined,
        types: normalised.type ? [normalised.type] : undefined,
      });
      // One card per family; the family's variants are chosen on its product page.
      // A text search ranks by relevance unless another order was asked for.
      const relevance = Boolean(normalised.q) && (normalised.sort === "featured" || normalised.sort === "relevance");
      const cards = collapseFamilies(matches.sort(SORTERS.featured)).sort(relevance ? (a, b) => searchScore(b, normalised.q) - searchScore(a, normalised.q) : SORTERS[normalised.sort]);
      const { items, total, page, pageSize, pageCount } = paginate(cards, normalised.page);
      return { items, total, page, pageSize, pageCount, query: { ...normalised, page } };
    },

    async getProductsByIds(ids) {
      const seen = new Set<string>();
      return ids.flatMap((id) => {
        const v = viewById.get(id);
        if (!v || seen.has(id)) return [];
        seen.add(id);
        return [v];
      });
    },

    async getProductsBySlugs(slugs) {
      const out: Record<string, ProductView> = {};
      for (const s of slugs) {
        const p = productBySlug.get(s) ?? productByAlias.get(s);
        if (p) out[s] = viewById.get(p.id)!;
      }
      return out;
    },

    async resolveSlug(slug) {
      const current = productBySlug.get(slug);
      const p = current ?? productByAlias.get(slug);
      if (!p) return null;
      return { product: toDetail(p, directories, { variants: variantsOf(p), relations: resolveRelations(p), suggestions: suggestionsOf(p) }), redirectTo: current ? null : p.slug };
    },

    async getFeatured(limit) {
      const cards = collapseFamilies(data.products.filter((p) => p.featured).map((p) => ({ ...viewById.get(p.id)!, features: p.features })));
      return cards.slice(0, limit);
    },

    async getShowcase(perCategory, maxCategories) {
      const out = new Map<string, ProductView>();
      for (const v of collapseFamilies(views.filter((x) => x.featured)).slice(0, perCategory)) out.set(v.id, v);
      for (const c of data.categories.slice(0, maxCategories)) {
        for (const v of collapseFamilies(views.filter((x) => x.category.slug === c.slug)).slice(0, perCategory)) out.set(v.id, v);
      }
      return [...out.values()];
    },

    async getFinderPool(rows) {
      // Per region / licence combination keep the first member of each of the first `rows` families. The
      // client shows one row per family, so any filter's top `rows` families are always in this pool.
      const taken = new Map<string, Set<string>>();
      const picked = new Set<string>();
      for (const v of [...views].sort(SORTERS.featured)) {
        const combo = `${v.region}|${v.licenceType}`;
        const families = taken.get(combo) ?? new Set<string>();
        taken.set(combo, families);
        if (!families.has(v.familyId) && families.size < rows) {
          families.add(v.familyId);
          picked.add(v.id);
        }
      }
      return views.filter((v) => picked.has(v.id)).sort(SORTERS.featured);
    },

    async getTopByCategory(categorySlug, limit) {
      return collapseFamilies(views.filter((v) => v.category.slug === categorySlug)).slice(0, limit);
    },

    async getShelf(spec, limit) {
      const flagged = new Set(data.products.filter((p) => p.bestSeller).map((p) => p.id));
      const matchers = (spec.any ?? []).filter((m) => m.category || m.subcategory || m.publisher);
      const inShelf = (v: ProductView) =>
        (!spec.any || matchers.some((m) => (!m.category || m.category === v.category.slug) && (!m.subcategory || m.subcategory === v.subcategory?.slug) && (!m.publisher || m.publisher === v.publisher.slug))) &&
        (!spec.bestSeller || flagged.has(v.id));
      const list = views.filter(inShelf);
      // The in-memory data has no creation date, so "newest" is the later-listed products first.
      const ordered = spec.order === "newest" ? [...list].reverse() : [...list].sort((a, b) => Number(purchasable(b)) - Number(purchasable(a)) || SORTERS.featured(a, b) || byName(a, b));
      return ordered.slice(0, limit);
    },

    async getDeals(limit) {
      const deals = views.filter((v) => discountOf(v) > 0 && purchasable(v)).sort((a, b) => discountOf(b) - discountOf(a) || byName(a, b));
      return collapseFamilies(deals).slice(0, limit);
    },

    async getCategoryEntries() {
      return data.categories.map((c) => ({ slug: c.slug, name: c.name, description: c.description, productCount: countBy("category", c.slug) }));
    },

    async getCategoryDetail(slug) {
      const c = categoryBy.get(slug);
      if (!c) return null;
      const families = (pred: (p: Product) => boolean) => new Set(data.products.filter(pred).map((p) => p.familyId)).size;
      return {
        slug: c.slug,
        name: c.name,
        description: c.description,
        familyCount: families((p) => p.category === slug),
        subcategories: (c.subcategories ?? []).map((s) => ({ slug: s.slug, name: s.name, familyCount: families((p) => p.category === slug && p.subcategory === s.slug) })),
      };
    },

    async getPublisherEntries() {
      return data.publishers.map((pub) => {
        const mine = data.products.filter((p) => p.publisher === pub.slug);
        const slugs = [...new Set(mine.map((p) => p.category))];
        return {
          slug: pub.slug,
          name: pub.name,
          description: pub.description,
          productCount: mine.length,
          categories: slugs.map((s) => categoryBy.get(s)!.name),
          categorySlugs: slugs,
        };
      });
    },

    async getLicenceTypeCounts() {
      const counts: Record<string, number> = {};
      for (const p of data.products) if (p.licenceType) counts[p.licenceType] = (counts[p.licenceType] ?? 0) + 1;
      return counts;
    },

    async getFilterFacets(scope) {
      const pool = scope?.category ? data.products.filter((p) => p.category === scope.category) : data.products;
      const regions = REGIONS.filter((r) => pool.some((p) => p.region === r));
      const types = LICENCE_TYPES.filter((t) => pool.some((p) => p.licenceType === t));
      const platforms = [...new Set(pool.flatMap((p) => p.platforms))].sort();
      const subcategories = data.categories.flatMap((c) => (c.subcategories ?? []).filter((s) => pool.some((p) => p.subcategory === s.slug)).map((s) => ({ ...s, category: c.slug })));
      const distinct = (pick: (p: Product) => string | null) => [...new Set(pool.map(pick).filter((x): x is string => x !== null))].sort();
      const publishers = data.publishers.filter((pub) => pool.some((p) => p.publisher === pub.slug)).map(({ slug, name }) => ({ slug, name }));
      const orderable = new Set(pool.map((p) => isOrderable(viewById.get(p.id)!)));
      return {
        regions, types, platforms, subcategories, publishers,
        editions: distinct((p) => p.edition),
        architectures: distinct((p) => p.architecture),
        availability: orderable.size > 1 ? (["orderable", "reference"] as const).slice() : [],
      };
    },

    async getTotalCount() {
      return new Set(data.products.map((p) => p.familyId)).size;
    },

    async getStaticSlugs(limit) {
      return [...data.products].sort((a, b) => Number(b.featured) - Number(a.featured)).slice(0, limit).map((p) => p.slug);
    },
  };
}

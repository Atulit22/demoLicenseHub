// The storefront's catalogue repository, backed by PostgreSQL: the runtime source of truth for every storefront
// catalogue read (listing, search, filters, sorting, pagination, product pages, relations, navigation lookups).
// The approved catalogue JSON is only the seed/import source (see catalogueSeed.ts).
//
// Shape of the queries (all bounded, no per-row queries):
//   list    count query + ONE SQL statement that filters, collapses families to a representative and sorts,
//           with LIMIT/OFFSET = one page of ids; then ONE hydrate query (+ one grouped licence-stock query)
//           for that page only. A page costs 4 round trips however large the catalogue is.
//   detail  the variant, its siblings (<= 20), its relations (<= 32) and two <= 4-row suggestion lists.
//
// A record is shown to customers when it is a reference listing that has not been withdrawn, or an active
// commercial product. A record is orderable only under commerce/variant.ts `orderability` (the one rule):
// everything else is rendered "Not yet available to order".

import { hideTestFixtures, TEST_FIXTURE_CATEGORY_SLUG, TEST_FIXTURE_PUBLISHER_SLUG, TEST_FIXTURE_SOURCE } from "./fixtureVisibility";
import { comparePrice, sellingPrice } from "@/lib/format";
import { PAGE_SIZE } from "@/lib/catalogue/pagination";
import type { CatalogueRepository } from "@/lib/catalogue/repository";
import { flattenRequirements, renderableImage } from "@/lib/catalogue/views";
import type {
  AvailabilityStatus,
  CatalogueQuery,
  DirectoryEntry,
  FilterFacets,
  LicenceType,
  Product,
  ProductDetail,
  ProductImage,
  ProductView,
  PublisherEntry,
  ShelfMatcher,
  ShelfSpec,
  VariantSummary,
} from "@/types/catalogue";
import { REGIONS, LICENCE_TYPES } from "@/types/catalogue";
import { orderability } from "../commerce/variant";
import { Prisma, type Db } from "../db/prisma";
import { keyStockFor, toVariant, variantSelect, type VariantRow } from "./products";
import { STORE_CURRENCY } from "../../lib/currency";

const RELATION_LIMIT = 8;
const VARIANT_LIMIT = 20;
const SUGGESTION_LIMIT = 4;
const MAX_IDS = 100;

// ---------- SQL building blocks (every value is a bound parameter; fragments are constants) ----------

const VISIBLE_ALL = Prisma.sql`((v.origin = 'reference' AND v.status IN ('active', 'inactive')) OR (v.origin = 'commercial' AND v.status = 'active'))`;
const VISIBLE_PUBLIC = Prisma.sql`(${VISIBLE_ALL} AND v."sourceName" IS DISTINCT FROM ${TEST_FIXTURE_SOURCE})`;
/** Which variants the storefront shows: the approved ones, and (on the running site) never an integration-test fixture. */
const visible = () => (hideTestFixtures() ? VISIBLE_PUBLIC : VISIBLE_ALL);
/** Categories and publishers that exist only for tests are left out of every directory, filter and count on the running site. */
const hiddenCategory = () => (hideTestFixtures() ? Prisma.sql`c.slug <> ${TEST_FIXTURE_CATEGORY_SLUG}` : Prisma.sql`TRUE`);
const hiddenPublisher = () => (hideTestFixtures() ? Prisma.sql`pub.slug <> ${TEST_FIXTURE_PUBLISHER_SLUG}` : Prisma.sql`TRUE`);
const FROM = Prisma.sql`FROM "ProductVariant" v
  JOIN "ProductFamily" f ON f.id = v."familyId"
  JOIN "Publisher" pub ON pub.id = f."publisherId"
  JOIN "Category" c ON c.id = f."categoryId"
  LEFT JOIN "Subcategory" s ON s.id = f."subcategoryId"
  LEFT JOIN "VariantPrice" p ON p."variantId" = v.id AND p.currency = ${STORE_CURRENCY}`;
/**
 * Mirrors commerce/variant.ts `orderability` (with commerce on), including supplier agreement and licence-key stock. A key whose hold has run
 * out is sellable (the reserve rule sells it). This display query has no injected clock, so it reads the database clock as UTC, which is the
 * zone the reservedUntil column holds.
 */
const ORDERABLE = Prisma.sql`(
  v.origin = 'commercial' AND v.status = 'active'
  AND p."sellingPriceCents" IS NOT NULL AND p."priceBasis" = 'licensehub'
  AND v.availability IN ('in_stock', 'low_stock') AND (v."stockQuantity" IS NULL OR v."stockQuantity" > 0)
  AND EXISTS (SELECT 1 FROM "SupplierProduct" sp JOIN "Supplier" su ON su.id = sp."supplierId" WHERE sp."variantId" = v.id AND sp."mappingStatus" = 'mapped' AND su.active AND su."agreementConfirmed")
  AND (NOT EXISTS (SELECT 1 FROM "LicenceInventory" li WHERE li."variantId" = v.id) OR EXISTS (SELECT 1 FROM "LicenceInventory" li WHERE li."variantId" = v.id AND (li.status = 'available' OR (li.status = 'reserved' AND li."reservedUntil" <= (now() AT TIME ZONE 'UTC'))) AND (li."expiresAt" IS NULL OR li."expiresAt" > (now() AT TIME ZONE 'UTC'))))
)`;
/** Tresbizz's selling price only: a publisher reference price never counts. */
const PRICE = Prisma.sql`CASE WHEN p."priceBasis" = 'licensehub' THEN p."sellingPriceCents" END`;
const DISCOUNT = Prisma.sql`CASE WHEN p."priceBasis" = 'licensehub' AND p."listPriceCents" > p."sellingPriceCents" THEN 1 - p."sellingPriceCents"::float / p."listPriceCents" ELSE 0 END`;
const AVAILABILITY_RANK = Prisma.sql`CASE WHEN ${ORDERABLE} THEN (CASE v.availability WHEN 'in_stock' THEN 0 ELSE 1 END) WHEN v.origin = 'commercial' AND v.availability = 'out_of_stock' THEN 2 WHEN v.origin = 'commercial' AND v.availability = 'unavailable' THEN 3 ELSE 4 END`;

const IDENTITY = Prisma.sql`lower(concat_ws(' ', v.name, v."variantLabel", v.edition, v.sku, v.architecture))`;
const CONTEXT = Prisma.sql`lower(concat_ws(' ', pub.name, c.name, s.name, array_to_string(v.platforms, ' '), v.kind::text))`;
const BODY = Prisma.sql`lower(coalesce(v."shortDescription", v.description, ''))`;

const and = (parts: Prisma.Sql[]) => Prisma.join(parts, " AND ");
const like = (t: string) => `%${t.replace(/[\\%_]/g, "\\$&")}%`;
const terms = (q: string | undefined) => (q ?? "").toLowerCase().split(/[\s,]+/).filter(Boolean);

export interface Filter {
  q?: string;
  publisher?: string;
  category?: string;
  subcategory?: string;
  platform?: string;
  edition?: string;
  architecture?: string;
  region?: string;
  type?: LicenceType;
  availability?: "orderable" | "reference";
  featured?: boolean;
  bestSeller?: boolean;
  /** Alternatives: a product matching any one (all of its fields together) is kept. No usable matcher = nothing matches. */
  any?: readonly ShelfMatcher[];
  orderable?: boolean;
  discounted?: boolean;
  excludeIds?: readonly string[];
  excludeFamilyIds?: readonly string[];
}

/** `(a AND b) OR (c)` over the matchers that name something; an empty list is FALSE so a mistyped tab shows nothing, never everything. */
function anyOf(matchers: readonly ShelfMatcher[]): Prisma.Sql {
  const alternatives = matchers.flatMap((m) => {
    const parts: Prisma.Sql[] = [];
    if (m.publisher) parts.push(Prisma.sql`pub.slug = ${m.publisher}`);
    if (m.category) parts.push(Prisma.sql`c.slug = ${m.category}`);
    if (m.subcategory) parts.push(Prisma.sql`s.slug = ${m.subcategory}`);
    return parts.length ? [Prisma.sql`(${and(parts)})`] : [];
  });
  return alternatives.length ? Prisma.sql`(${Prisma.join(alternatives, " OR ")})` : Prisma.sql`FALSE`;
}

function conditions(f: Filter): Prisma.Sql[] {
  const c: Prisma.Sql[] = [visible()];
  if (f.publisher) c.push(Prisma.sql`pub.slug = ${f.publisher}`);
  if (f.category) c.push(Prisma.sql`c.slug = ${f.category}`);
  if (f.subcategory) c.push(Prisma.sql`s.slug = ${f.subcategory}`);
  if (f.platform) c.push(Prisma.sql`${f.platform} = ANY(v.platforms)`);
  if (f.edition) c.push(Prisma.sql`v.edition = ${f.edition}`);
  if (f.architecture) c.push(Prisma.sql`v.architecture = ${f.architecture}`);
  if (f.region) c.push(Prisma.sql`v.region = ${f.region}`);
  if (f.type) c.push(Prisma.sql`v."licenceType" = ${f.type.replace("-", "_")}::"LicenceType"`);
  if (f.availability === "orderable" || f.orderable) c.push(ORDERABLE);
  if (f.availability === "reference") c.push(Prisma.sql`NOT ${ORDERABLE}`);
  if (f.featured) c.push(Prisma.sql`v.featured`);
  if (f.bestSeller) c.push(Prisma.sql`v."bestSeller"`);
  if (f.any) c.push(anyOf(f.any));
  if (f.discounted) c.push(Prisma.sql`${DISCOUNT} > 0`);
  if (f.excludeIds?.length) c.push(Prisma.sql`v.id NOT IN (${Prisma.join([...f.excludeIds])})`);
  if (f.excludeFamilyIds?.length) c.push(Prisma.sql`v."familyId" NOT IN (${Prisma.join([...f.excludeFamilyIds])})`);
  for (const t of terms(f.q)) c.push(Prisma.sql`(${IDENTITY} || ' ' || ${CONTEXT} || ' ' || ${BODY}) LIKE ${like(t)} ESCAPE '\\'`);
  return c;
}

/** Same weights as filterProducts.searchScore: identity 3, context 1, description 0.2, phrase bonus 10, name prefix 5. */
function scoreSql(q: string | undefined): Prisma.Sql {
  const ts = terms(q);
  if (ts.length === 0) return Prisma.sql`0`;
  const phrase = ts.join(" ");
  const parts = ts.map((t) => Prisma.sql`(CASE WHEN ${IDENTITY} LIKE ${like(t)} ESCAPE '\\' THEN 3 WHEN ${CONTEXT} LIKE ${like(t)} ESCAPE '\\' THEN 1 ELSE 0.2 END)`);
  return Prisma.sql`(${Prisma.join(parts, " + ")} + (CASE WHEN ${IDENTITY} LIKE ${like(phrase)} ESCAPE '\\' THEN 10 ELSE 0 END) + (CASE WHEN lower(v.name) LIKE ${like(phrase).slice(1)} ESCAPE '\\' THEN 5 ELSE 0 END))`;
}

type OrderName = CatalogueQuery["sort"] | "deals" | "plain";
const ORDER: Record<OrderName, Prisma.Sql> = {
  featured: Prisma.sql`featured DESC, name ASC, id ASC`,
  relevance: Prisma.sql`score DESC, featured DESC, name ASC, id ASC`,
  "name-asc": Prisma.sql`name ASC, id ASC`,
  "brand-asc": Prisma.sql`pubname ASC, name ASC, id ASC`,
  "price-asc": Prisma.sql`(price IS NULL), price ASC, name ASC, id ASC`,
  "price-desc": Prisma.sql`(price IS NULL), price DESC, name ASC, id ASC`,
  availability: Prisma.sql`arank ASC, featured DESC, name ASC, id ASC`,
  deals: Prisma.sql`disc DESC, name ASC, id ASC`,
  plain: Prisma.sql`featured DESC, name ASC, id ASC`,
};

interface RepRow { id: string; fam_count: bigint }

/** One representative variant per family (the cheapest orderable one, else the cheapest), sorted, one page of them. */
async function representatives(db: Db, f: Filter, order: OrderName, limit: number, offset = 0): Promise<{ id: string; count: number }[]> {
  const rows = await db.$queryRaw<RepRow[]>(Prisma.sql`
    WITH cand AS (
      SELECT v.id, v."familyId" AS fid, v.name, v.featured, pub.name AS pubname,
             ${ORDERABLE} AS orderable, ${PRICE} AS price, ${DISCOUNT} AS disc, ${AVAILABILITY_RANK} AS arank, ${scoreSql(f.q)} AS score,
             count(*) OVER (PARTITION BY v."familyId") AS fam_count
      ${FROM} WHERE ${and(conditions(f))}
    ), rep AS (
      SELECT DISTINCT ON (fid) * FROM cand ORDER BY fid, orderable DESC, price ASC NULLS LAST, name ASC, id ASC
    )
    SELECT id, fam_count FROM rep ORDER BY ${ORDER[order]} LIMIT ${limit} OFFSET ${offset}`);
  return rows.map((r) => ({ id: r.id, count: Number(r.fam_count) }));
}

async function familyTotal(db: Db, f: Filter): Promise<number> {
  const [row] = await db.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT count(DISTINCT v."familyId") AS n ${FROM} WHERE ${and(conditions(f))}`);
  return Number(row?.n ?? 0);
}

// ---------- hydration: rows -> the storefront's view shapes ----------

const viewSelect = {
  ...variantSelect,
  shortDescription: true,
  description: true,
  features: true,
  included: true,
  architecture: true,
  edition: true,
  kind: true,
  featured: true,
  images: true,
  activation: true,
  regionNote: true,
  availabilityText: true,
  deliveryNote: true,
  requirements: true,
  family: { select: { catalogueFamilyId: true, publisher: { select: { slug: true, name: true } }, category: { select: { slug: true, name: true } }, subcategory: { select: { slug: true, name: true } } } },
} satisfies Prisma.ProductVariantSelect;
type Row = Prisma.ProductVariantGetPayload<{ select: typeof viewSelect }>;

type KeyStock = Awaited<ReturnType<typeof keyStockFor>>;

const toStatus = (r: Row, ks: KeyStock): AvailabilityStatus => {
  const cv = toVariant(r as unknown as VariantRow, STORE_CURRENCY, ks);
  const o = orderability(cv, true);
  if (o.orderable) return r.availability === "low_stock" ? "low-stock" : "in-stock";
  if (cv.origin === "commercial" && o.reason === "out_of_stock") return "out-of-stock";
  // A commercial product the price list marks out of stock is shown as out of stock even when it carries no price (never as "unknown", never as available).
  if (cv.origin === "commercial" && r.availability === "out_of_stock") return "out-of-stock";
  if (cv.origin === "commercial" && o.reason === "unavailable" && r.availability === "unavailable") return "unavailable";
  return "unknown";
};

export function rowToView(r: Row, ks: KeyStock): ProductView {
  const price = r.prices.find((p) => p.currency === STORE_CURRENCY);
  const own = price && price.sellingPriceCents !== null && price.priceBasis === "licensehub";
  const images = (Array.isArray(r.images) ? r.images : []) as unknown as ProductImage[];
  const primary = images.find((i) => i.role === "primary") ?? images[0];
  return {
    id: r.catalogueProductId,
    familyId: r.family.catalogueFamilyId,
    slug: r.slug,
    name: r.name,
    variantLabel: r.variantLabel,
    publisher: r.family.publisher,
    category: r.family.category,
    subcategory: r.family.subcategory,
    sku: r.sku,
    description: r.shortDescription ?? r.description,
    platforms: r.platforms ?? [],
    architecture: r.architecture,
    edition: r.edition,
    kind: r.kind,
    family: null,
    licenceType: r.licenceType === "second_hand" ? "second-hand" : r.licenceType,
    termMonths: r.termMonths,
    region: (r.region as ProductView["region"]) ?? null,
    devices: r.devicesUnlimited ? "unlimited" : r.devices,
    users: r.users,
    priceCents: own ? price.sellingPriceCents : (price?.referencePriceCents ?? null),
    listPriceCents: own ? price.listPriceCents : null,
    priceBasis: own ? "licensehub" : price?.referencePriceCents != null ? "publisher-reference" : null,
    availability: { status: toStatus(r, ks), quantity: null, text: r.availabilityText, delivery: r.deliveryNote },
    featured: r.featured,
    image: renderableImage(primary, r.name),
  };
}

async function hydrate(db: Db, where: Prisma.ProductVariantWhereInput, take: number): Promise<{ rows: Row[]; ks: KeyStock }> {
  // relationLoadStrategy "join": publisher, category, prices and supplier mappings come back in the SAME statement.
  const rows = await db.productVariant.findMany({ relationLoadStrategy: "join", where, select: viewSelect, take });
  return { rows, ks: await keyStockFor(db, rows.map((r) => r.id)) };
}

/** Views for representative ids, in the given order, tagged with the family size. */
async function viewsFor(db: Db, reps: { id: string; count: number }[], withFeatures = false): Promise<ProductView[]> {
  if (reps.length === 0) return [];
  const { rows, ks } = await hydrate(db, { id: { in: reps.map((r) => r.id) } }, reps.length);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return reps.flatMap(({ id, count }) => {
    const r = byId.get(id);
    if (!r) return [];
    const v = rowToView(r, ks);
    return [{ ...v, ...(withFeatures ? { features: r.features ?? [] } : {}), family: count > 1 ? { count, fromPriceCents: sellingPrice(v) } : null }];
  });
}

const isVisible = (r: { origin: string; status: string }) => (r.origin === "reference" && (r.status === "active" || r.status === "inactive")) || (r.origin === "commercial" && r.status === "active");
const VISIBLE_PRISMA_ALL: Prisma.ProductVariantWhereInput = { OR: [{ origin: "reference", status: { in: ["active", "inactive"] } }, { origin: "commercial", status: "active" }] };
const visiblePrisma = (): Prisma.ProductVariantWhereInput => (hideTestFixtures() ? { AND: [VISIBLE_PRISMA_ALL, { OR: [{ sourceName: null }, { sourceName: { not: TEST_FIXTURE_SOURCE } }] }] } : VISIBLE_PRISMA_ALL);

function toSummary(v: ProductView): VariantSummary {
  return { id: v.id, slug: v.slug, sku: v.sku, name: v.name, variantLabel: v.variantLabel, licenceType: v.licenceType, termMonths: v.termMonths, devices: v.devices, users: v.users, region: v.region, platforms: v.platforms, priceCents: v.priceCents, listPriceCents: v.listPriceCents, availability: v.availability.status };
}

const NO_FACET: FilterFacets = { regions: [], types: [], platforms: [], subcategories: [], editions: [], architectures: [], publishers: [], availability: [] };

export function createStorefrontRepository(db: Db): CatalogueRepository {
  /** Unknown publisher / category / subcategory / platform / edition / architecture in the URL are dropped, as before. */
  async function normalise(q: CatalogueQuery): Promise<CatalogueQuery> {
    const [pub, cats, plat, ed, arch] = await Promise.all([
      q.publisher ? db.publisher.findUnique({ where: { slug: q.publisher }, select: { slug: true } }) : null,
      db.category.findMany({ where: hideTestFixtures() ? { slug: { not: TEST_FIXTURE_CATEGORY_SLUG } } : undefined, select: { slug: true, subcategories: { select: { slug: true } } } }),
      q.platform ? db.$queryRaw<unknown[]>(Prisma.sql`SELECT 1 FROM "ProductVariant" v WHERE ${q.platform} = ANY(v.platforms) AND ${visible()} LIMIT 1`) : null,
      q.edition ? db.productVariant.findFirst({ where: { edition: q.edition, AND: [visiblePrisma()] }, select: { id: true } }) : null,
      q.architecture ? db.productVariant.findFirst({ where: { architecture: q.architecture, AND: [visiblePrisma()] }, select: { id: true } }) : null,
    ]);
    const category = cats.find((c) => c.slug === q.category)?.slug;
    const subOwner = cats.find((c) => c.subcategories.some((s) => s.slug === q.subcategory));
    return {
      ...q,
      publisher: pub && !(hideTestFixtures() && pub.slug === TEST_FIXTURE_PUBLISHER_SLUG) ? q.publisher : undefined,
      category,
      subcategory: q.subcategory && subOwner && (!category || category === subOwner.slug) ? q.subcategory : undefined,
      platform: plat && plat.length ? q.platform : undefined,
      edition: ed ? q.edition : undefined,
      architecture: arch ? q.architecture : undefined,
    };
  }

  const detailExtras = async (r: Row, ks: KeyStock): Promise<Pick<ProductDetail, "variants" | "relations" | "suggestions">> => {
    const [siblings, rels] = await Promise.all([
      hydrate(db, { familyId: r.familyId, id: { not: r.id }, AND: [visiblePrisma()] }, VARIANT_LIMIT),
      db.productRelation.findMany({
        relationLoadStrategy: "join",
        where: { fromId: r.id, to: visiblePrisma() },
        orderBy: [{ kind: "asc" }, { position: "asc" }],
        take: RELATION_LIMIT * 4,
        select: { kind: true, position: true, to: { select: viewSelect } },
      }),
    ]);
    const variants = siblings.rows
      .map((x) => rowToView(x, siblings.ks))
      .sort((a, b) => comparePrice(sellingPrice(a), sellingPrice(b)) || a.name.localeCompare(b.name))
      .map(toSummary);
    const relKs = await keyStockFor(db, rels.map((x) => x.to.id));
    const relations: ProductDetail["relations"] = { related: [], recommended: [], bundles: [], upgrades: [] };
    const bucket = { related: "related", recommended: "recommended", bundle: "bundles", upgrade: "upgrades" } as const;
    for (const x of rels) {
      const list = relations[bucket[x.kind]];
      if (list.length < RELATION_LIMIT && x.to.id !== r.id && isVisible(x.to) && !list.some((v) => v.id === x.to.catalogueProductId)) list.push(rowToView(x.to, relKs));
    }
    // Deterministic suggestions of ORDERABLE products only, so a catalogue of reference listings suggests nothing.
    const excl = { excludeIds: [r.id, ...rels.map((x) => x.to.id)], excludeFamilyIds: [r.familyId], orderable: true };
    const similar = await viewsFor(db, await representatives(db, { ...excl, category: r.family.category.slug }, "plain", SUGGESTION_LIMIT));
    const samePublisher = await viewsFor(db, await representatives(db, { ...excl, publisher: r.family.publisher.slug, excludeIds: [...excl.excludeIds, ...similar.map((v) => v.id)] }, "plain", SUGGESTION_LIMIT));
    void ks;
    return { variants, relations, suggestions: { similar, samePublisher } };
  };

  return {
    async queryProducts(raw) {
      const q = await normalise(raw);
      const f: Filter = { q: q.q, publisher: q.publisher, category: q.category, subcategory: q.subcategory, platform: q.platform, edition: q.edition, architecture: q.architecture, region: q.region, type: q.type, availability: q.availability };
      const total = await familyTotal(db, f);
      const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
      const page = Math.min(Math.max(1, Math.floor(q.page)), pageCount);
      // A text search ranks by relevance unless another order was asked for.
      const order: OrderName = q.q && (q.sort === "featured" || q.sort === "relevance") ? "relevance" : q.sort;
      const items = total === 0 ? [] : await viewsFor(db, await representatives(db, f, order, PAGE_SIZE, (page - 1) * PAGE_SIZE));
      return { items, total, page, pageSize: PAGE_SIZE, pageCount, query: { ...q, page } };
    },

    async getProductsByIds(ids) {
      const unique = [...new Set(ids)].slice(0, MAX_IDS);
      if (unique.length === 0) return [];
      const { rows, ks } = await hydrate(db, { catalogueProductId: { in: unique }, AND: [visiblePrisma()] }, MAX_IDS);
      const byId = new Map(rows.map((r) => [r.catalogueProductId, rowToView(r, ks)]));
      return unique.flatMap((id) => byId.get(id) ?? []);
    },

    async getProductsBySlugs(slugs) {
      const unique = [...new Set(slugs)].slice(0, MAX_IDS);
      const out: Record<string, ProductView> = {};
      if (unique.length === 0) return out;
      const { rows, ks } = await hydrate(db, { AND: [visiblePrisma(), { OR: [{ slug: { in: unique } }, { slugAliases: { some: { slug: { in: unique } } } }] }] }, MAX_IDS * 2);
      const aliases = await db.productSlugAlias.findMany({ where: { slug: { in: unique } }, select: { slug: true, variantId: true } });
      const byId = new Map(rows.map((r) => [r.id, r]));
      for (const r of rows) if (unique.includes(r.slug)) out[r.slug] = rowToView(r, ks);
      for (const a of aliases) if (!out[a.slug] && byId.has(a.variantId)) out[a.slug] = rowToView(byId.get(a.variantId)!, ks);
      return out;
    },

    async resolveSlug(slug) {
      const alias = await db.productSlugAlias.findUnique({ where: { slug }, select: { variantId: true } });
      const { rows, ks } = await hydrate(db, { AND: [visiblePrisma(), { OR: [{ slug }, ...(alias ? [{ id: alias.variantId }] : [])] }] }, 2);
      const r = rows.find((x) => x.slug === slug) ?? rows.find((x) => x.id === alias?.variantId);
      if (!r) return null;
      const view = rowToView(r, ks);
      const images = ((Array.isArray(r.images) ? r.images : []) as unknown as ProductImage[]).slice().sort((a, b) => Number(b.role === "primary") - Number(a.role === "primary"));
      const sub = r.family.subcategory;
      const product: ProductDetail = {
        ...view,
        description: r.description ?? r.shortDescription,
        shortDescription: r.shortDescription,
        subcategory: sub,
        architecture: r.architecture,
        regionNote: r.regionNote,
        activation: r.activation,
        features: r.features ?? [],
        included: r.included ?? [],
        requirements: flattenRequirements((r.requirements ?? { general: [], minimum: [], recommended: [] }) as Product["requirements"]),
        gallery: images.flatMap((i) => renderableImage(i, r.name) ?? []),
        vatClass: r.taxClass === "exempt" ? "unknown" : r.taxClass,
        ...(await detailExtras(r, ks)),
      };
      return { product, redirectTo: r.slug === slug ? null : r.slug };
    },

    async getFeatured(limit) {
      return viewsFor(db, await representatives(db, { featured: true }, "plain", limit), true);
    },

    async getShowcase(perCategory, maxCategories) {
      const out = new Map<string, ProductView>();
      for (const v of await viewsFor(db, await representatives(db, { featured: true }, "plain", perCategory))) out.set(v.id, v);
      const cats = await db.category.findMany({ orderBy: [{ position: "asc" }, { name: "asc" }], take: maxCategories, select: { slug: true } });
      for (const c of cats) for (const v of await viewsFor(db, await representatives(db, { category: c.slug }, "plain", perCategory))) out.set(v.id, v);
      return [...out.values()];
    },

    async getFinderPool(rows) {
      const ids = await db.$queryRaw<{ id: string }[]>(Prisma.sql`
        WITH m AS (
          SELECT DISTINCT ON (v.region, v."licenceType", v."familyId") v.id, v.region, v."licenceType", v.featured, v.name
          FROM "ProductVariant" v WHERE ${visible()}
          ORDER BY v.region, v."licenceType", v."familyId", v.featured DESC, v.name, v.id
        ), r AS (SELECT id, featured, name, row_number() OVER (PARTITION BY region, "licenceType" ORDER BY featured DESC, name, id) AS rn FROM m)
        SELECT id FROM r WHERE rn <= ${rows} ORDER BY featured DESC, name, id`);
      return viewsFor(db, ids.map((x) => ({ id: x.id, count: 1 })));
    },

    async getTopByCategory(categorySlug, limit) {
      return viewsFor(db, await representatives(db, { category: categorySlug }, "plain", limit));
    },

    async getShelf(spec: ShelfSpec, limit: number) {
      const order = spec.order === "newest" ? Prisma.sql`v."createdAt" DESC, v.name ASC, v.id ASC` : Prisma.sql`${ORDERABLE} DESC, v.featured DESC, v.name ASC, v.id ASC`;
      const ids = await db.$queryRaw<{ id: string }[]>(
        Prisma.sql`SELECT v.id ${FROM} WHERE ${and(conditions({ any: spec.any, bestSeller: spec.bestSeller }))} ORDER BY ${order} LIMIT ${limit}`,
      );
      return viewsFor(db, ids.map((x) => ({ id: x.id, count: 1 })));
    },

    async getDeals(limit) {
      return viewsFor(db, await representatives(db, { orderable: true, discounted: true }, "deals", limit));
    },

    async getCategoryEntries() {
      const rows = await db.$queryRaw<{ slug: string; name: string; description: string | null; n: bigint }[]>(Prisma.sql`
        SELECT c.slug, c.name, c.description, count(v.id) AS n FROM "Category" c
        LEFT JOIN "ProductFamily" f ON f."categoryId" = c.id LEFT JOIN "ProductVariant" v ON v."familyId" = f.id AND ${visible()}
        WHERE ${hiddenCategory()}
        GROUP BY c.id ORDER BY c.position, c.name`);
      return rows.map((r): DirectoryEntry => ({ slug: r.slug, name: r.name, description: r.description ?? "", productCount: Number(r.n) }));
    },

    async getCategoryDetail(slug) {
      const c = await db.category.findUnique({ where: { slug }, select: { id: true, slug: true, name: true, description: true, subcategories: { orderBy: [{ position: "asc" }, { name: "asc" }], select: { id: true, slug: true, name: true } } } });
      if (!c || (hideTestFixtures() && c.slug === TEST_FIXTURE_CATEGORY_SLUG)) return null;
      const counts = await db.$queryRaw<{ sid: string | null; n: bigint }[]>(Prisma.sql`
        SELECT f."subcategoryId" AS sid, count(DISTINCT f.id) AS n FROM "ProductFamily" f JOIN "ProductVariant" v ON v."familyId" = f.id AND ${visible()}
        WHERE f."categoryId" = ${c.id} GROUP BY f."subcategoryId"`);
      const bySub = new Map(counts.map((x) => [x.sid, Number(x.n)]));
      return {
        slug: c.slug,
        name: c.name,
        description: c.description ?? "",
        familyCount: counts.reduce((n, x) => n + Number(x.n), 0),
        subcategories: c.subcategories.map((s) => ({ slug: s.slug, name: s.name, familyCount: bySub.get(s.id) ?? 0 })),
      };
    },

    async getPublisherEntries() {
      const rows = await db.$queryRaw<{ slug: string; name: string; description: string | null; cslug: string | null; cname: string | null; n: bigint }[]>(Prisma.sql`
        SELECT pub.slug, pub.name, pub.description, c.slug AS cslug, c.name AS cname, count(v.id) AS n
        FROM "Publisher" pub LEFT JOIN "ProductFamily" f ON f."publisherId" = pub.id LEFT JOIN "Category" c ON c.id = f."categoryId"
        LEFT JOIN "ProductVariant" v ON v."familyId" = f.id AND ${visible()}
        WHERE ${hiddenPublisher()} AND (c.id IS NULL OR ${hiddenCategory()})
        GROUP BY pub.id, c.id ORDER BY pub.position, pub.name, c.position, c.name`);
      const out = new Map<string, PublisherEntry>();
      for (const r of rows) {
        const e = out.get(r.slug) ?? { slug: r.slug, name: r.name, description: r.description ?? "", productCount: 0, categories: [], categorySlugs: [] };
        out.set(r.slug, e);
        if (r.cslug && Number(r.n) > 0) {
          e.productCount += Number(r.n);
          e.categories.push(r.cname!);
          e.categorySlugs.push(r.cslug);
        }
      }
      return [...out.values()];
    },

    async getLicenceTypeCounts() {
      const rows = await db.$queryRaw<{ t: string; n: bigint }[]>(Prisma.sql`SELECT v."licenceType"::text AS t, count(*) AS n FROM "ProductVariant" v WHERE ${visible()} AND v."licenceType" IS NOT NULL GROUP BY 1`);
      return Object.fromEntries(rows.map((r) => [r.t.replace("_", "-"), Number(r.n)]));
    },

    async getFilterFacets(scope) {
      const cond = and([visible(), ...(scope?.category ? [Prisma.sql`c.slug = ${scope.category}`] : [])]);
      const [regions, types, platforms, subs, editions, archs, pubs, avail] = await Promise.all([
        db.$queryRaw<{ x: string }[]>(Prisma.sql`SELECT DISTINCT v.region AS x ${FROM} WHERE ${cond} AND v.region IS NOT NULL`),
        db.$queryRaw<{ x: string }[]>(Prisma.sql`SELECT DISTINCT v."licenceType"::text AS x ${FROM} WHERE ${cond} AND v."licenceType" IS NOT NULL`),
        db.$queryRaw<{ x: string }[]>(Prisma.sql`SELECT DISTINCT unnest(v.platforms) AS x ${FROM} WHERE ${cond}`),
        db.$queryRaw<{ slug: string; name: string; category: string }[]>(Prisma.sql`SELECT DISTINCT s.slug, s.name, c.slug AS category, c."position" AS cp, s."position" AS sp ${FROM} WHERE ${cond} AND s.slug IS NOT NULL ORDER BY cp, sp, s.name`),
        db.$queryRaw<{ x: string }[]>(Prisma.sql`SELECT DISTINCT v.edition AS x ${FROM} WHERE ${cond} AND v.edition IS NOT NULL`),
        db.$queryRaw<{ x: string }[]>(Prisma.sql`SELECT DISTINCT v.architecture AS x ${FROM} WHERE ${cond} AND v.architecture IS NOT NULL`),
        db.$queryRaw<{ slug: string; name: string }[]>(Prisma.sql`SELECT DISTINCT pub.slug, pub.name, pub."position" AS pp ${FROM} WHERE ${cond} ORDER BY pp, pub.name`),
        db.$queryRaw<{ o: boolean | null; r: boolean | null }[]>(Prisma.sql`SELECT bool_or(${ORDERABLE}) AS o, bool_or(NOT ${ORDERABLE}) AS r ${FROM} WHERE ${cond}`),
      ]);
      const sorted = (xs: { x: string }[]) => xs.map((r) => r.x).sort();
      const regionSet = new Set(sorted(regions));
      const typeSet = new Set(sorted(types).map((t) => t.replace("_", "-")));
      return {
        ...NO_FACET,
        regions: REGIONS.filter((r) => regionSet.has(r)),
        types: LICENCE_TYPES.filter((t) => typeSet.has(t)),
        platforms: sorted(platforms),
        subcategories: subs.map(({ slug, name, category }) => ({ slug, name, category })),
        editions: sorted(editions),
        architectures: sorted(archs),
        publishers: pubs.map(({ slug, name }) => ({ slug, name })),
        availability: avail[0]?.o && avail[0]?.r ? (["orderable", "reference"] as const).slice() : [],
      };
    },

    async getTotalCount() {
      return familyTotal(db, {});
    },

    async getStaticSlugs(limit) {
      return (await db.productVariant.findMany({ where: visiblePrisma(), orderBy: [{ featured: "desc" }, { name: "asc" }], take: limit, select: { slug: true } })).map((r) => r.slug);
    },
  };
}


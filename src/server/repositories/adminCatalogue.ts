// Catalogue administration persistence: publishers, categories, subcategories, product families and variants
// ("products"), and the prices and availability of a variant. Reads are bounded and paged on the server; every
// write runs in one transaction with its audit record and applies the rules in admin/rules.ts to the row as it is
// at that moment. Nothing here takes a client value for something the server owns (origin, resale authorisation,
// stock derived from licence inventory, selling-price basis).

import { randomUUID } from "node:crypto";
import type { Db, PrismaClient } from "../db/prisma";
import { inTransaction, isUniqueViolation, Prisma } from "../db/prisma";
import { diffFields } from "../admin/audit";
import { paged, skipTake, type Paged, type PageRequest, type SortDir } from "../admin/paging";
import { AdminRuleError, checkAvailabilityChange, checkPriceChange, checkStatusChange, checkSubcategoryBelongs, type PriceInput } from "../admin/rules";
import { priceState, orderability, type Availability, type NotOrderableReason, type PriceSet, type PriceState } from "../commerce/variant";
import type { CatalogueOrigin, ProductStatus } from "../commerce/status";
import { appendAudit, type AuditActor } from "./adminAudit";
import { DEFAULT_CURRENCY, keyStockFor, toVariant, variantSelect } from "./products";

const conflict = (what: string) => new AdminRuleError("conflict", `${what} is already in use.`);
const notFound = (what: string) => new AdminRuleError("not_found", `${what} was not found.`);

// =============================== options for filters and forms ===============================

export interface CatalogueOptions {
  publishers: { id: string; name: string }[];
  categories: { id: string; name: string }[];
  subcategories: { id: string; name: string; categoryId: string }[];
}

/** Names for filter menus and forms. Bounded: a catalogue has hundreds of publishers at most, never millions. */
export async function catalogueOptions(db: Db): Promise<CatalogueOptions> {
  const [publishers, categories, subcategories] = await Promise.all([
    db.publisher.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" }, take: 1000 }),
    db.category.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" }, take: 200 }),
    db.subcategory.findMany({ select: { id: true, name: true, categoryId: true }, orderBy: { name: "asc" }, take: 1000 }),
  ]);
  return { publishers, categories, subcategories };
}

// =============================== publishers ===============================

export interface PublisherRow {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  familyCount: number;
  productCount: number;
  updatedAt: Date;
}

/** Counts of variants per publisher/category/subcategory for a page of ids: two grouped queries, not one per row. */
async function variantCounts(db: Db, by: "publisherId" | "categoryId" | "subcategoryId", ids: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (ids.length === 0) return out;
  const where: Prisma.ProductFamilyWhereInput = by === "publisherId" ? { publisherId: { in: ids } } : by === "categoryId" ? { categoryId: { in: ids } } : { subcategoryId: { in: ids } };
  const families = await db.productFamily.findMany({ where, select: { id: true, publisherId: true, categoryId: true, subcategoryId: true } });
  if (families.length === 0) return out;
  const owner = new Map(families.map((f) => [f.id, f[by]]));
  const groups = await db.productVariant.groupBy({ by: ["familyId"], where: { familyId: { in: families.map((f) => f.id) } }, _count: { _all: true } });
  for (const g of groups) {
    const key = owner.get(g.familyId);
    if (key) out.set(key, (out.get(key) ?? 0) + g._count._all);
  }
  return out;
}

export async function listPublishers(db: Db, f: { q?: string }, page: PageRequest, sort: "name" | "updated" | "families", dir: SortDir): Promise<Paged<PublisherRow>> {
  const where: Prisma.PublisherWhereInput = f.q ? { OR: [{ name: { contains: f.q, mode: "insensitive" } }, { slug: { contains: f.q, mode: "insensitive" } }] } : {};
  const orderBy: Prisma.PublisherOrderByWithRelationInput[] = [sort === "families" ? { families: { _count: dir } } : sort === "updated" ? { updatedAt: dir } : { name: dir }, { id: "asc" }];
  const [rows, total] = await Promise.all([
    db.publisher.findMany({ where, orderBy, ...skipTake(page), select: { id: true, slug: true, name: true, description: true, updatedAt: true, _count: { select: { families: true } } } }),
    db.publisher.count({ where }),
  ]);
  const counts = await variantCounts(db, "publisherId", rows.map((r) => r.id));
  return paged(rows.map((r) => ({ id: r.id, slug: r.slug, name: r.name, description: r.description, updatedAt: r.updatedAt, familyCount: r._count.families, productCount: counts.get(r.id) ?? 0 })), total, page);
}

export interface PublisherDetail extends PublisherRow {
  createdAt: Date;
  products: ProductLine[];
}

export async function getPublisher(db: Db, id: string): Promise<PublisherDetail | null> {
  const row = await db.publisher.findUnique({ where: { id }, select: { id: true, slug: true, name: true, description: true, createdAt: true, updatedAt: true, _count: { select: { families: true } } } });
  if (!row) return null;
  const [products, counts] = await Promise.all([productLines(db, { family: { publisherId: id } }, 50), variantCounts(db, "publisherId", [id])]);
  return { ...row, familyCount: row._count.families, productCount: counts.get(id) ?? 0, products };
}

export async function createPublisher(client: PrismaClient, actor: AuditActor, input: { slug: string; name: string; description: string | null }) {
  try {
    return await inTransaction(client, async (tx) => {
      const row = await tx.publisher.create({ data: input, select: { id: true, slug: true, name: true } });
      await appendAudit(tx, actor, { action: "publisher.create", entityType: "Publisher", entityId: row.id, metadata: { slug: row.slug, name: row.name } });
      return row;
    });
  } catch (e) {
    if (isUniqueViolation(e, "slug")) throw conflict("That slug");
    throw e;
  }
}

export function updatePublisher(client: PrismaClient, actor: AuditActor, id: string, patch: { name?: string; description?: string | null }) {
  return inTransaction(client, async (tx) => {
    const cur = await tx.publisher.findUnique({ where: { id }, select: { id: true, name: true, description: true } });
    if (!cur) throw notFound("The publisher");
    const diff = diffFields(cur, patch, ["name", "description"]);
    if (Object.keys(diff).length === 0) return { id, changed: false };
    await tx.publisher.update({ where: { id }, data: patch, select: { id: true } });
    await appendAudit(tx, actor, { action: "publisher.update", entityType: "Publisher", entityId: id, metadata: { changes: diff } });
    return { id, changed: true };
  });
}

/** Only a publisher with no product families can be deleted: nothing is ever orphaned. */
export function deletePublisher(client: PrismaClient, actor: AuditActor, id: string) {
  return inTransaction(client, async (tx) => {
    const cur = await tx.publisher.findUnique({ where: { id }, select: { id: true, slug: true, name: true, _count: { select: { families: true } } } });
    if (!cur) throw notFound("The publisher");
    if (cur._count.families > 0) throw new AdminRuleError("in_use", `This publisher still has ${cur._count.families} product ${cur._count.families === 1 ? "family" : "families"}. Move or remove them first.`);
    await tx.publisher.delete({ where: { id } });
    await appendAudit(tx, actor, { action: "publisher.delete", entityType: "Publisher", entityId: id, metadata: { slug: cur.slug, name: cur.name } });
    return { id };
  });
}

// =============================== categories and subcategories ===============================

export interface CategoryRow {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  subcategoryCount: number;
  familyCount: number;
  productCount: number;
  updatedAt: Date;
}

export async function listCategories(db: Db, f: { q?: string }, page: PageRequest, sort: "name" | "updated", dir: SortDir): Promise<Paged<CategoryRow>> {
  const where: Prisma.CategoryWhereInput = f.q ? { OR: [{ name: { contains: f.q, mode: "insensitive" } }, { slug: { contains: f.q, mode: "insensitive" } }] } : {};
  const [rows, total] = await Promise.all([
    db.category.findMany({
      where,
      orderBy: [sort === "updated" ? { updatedAt: dir } : { name: dir }, { id: "asc" }],
      ...skipTake(page),
      select: { id: true, slug: true, name: true, description: true, updatedAt: true, _count: { select: { subcategories: true, families: true } } },
    }),
    db.category.count({ where }),
  ]);
  const counts = await variantCounts(db, "categoryId", rows.map((r) => r.id));
  return paged(rows.map((r) => ({ id: r.id, slug: r.slug, name: r.name, description: r.description, updatedAt: r.updatedAt, subcategoryCount: r._count.subcategories, familyCount: r._count.families, productCount: counts.get(r.id) ?? 0 })), total, page);
}

export interface SubcategoryRow {
  id: string;
  slug: string;
  name: string;
  categoryId: string;
  categoryName: string;
  familyCount: number;
  productCount: number;
}

export async function listSubcategories(db: Db, f: { q?: string; categoryId?: string }, page: PageRequest): Promise<Paged<SubcategoryRow>> {
  const where: Prisma.SubcategoryWhereInput = {
    ...(f.categoryId ? { categoryId: f.categoryId } : {}),
    ...(f.q ? { OR: [{ name: { contains: f.q, mode: "insensitive" } }, { slug: { contains: f.q, mode: "insensitive" } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    db.subcategory.findMany({ where, orderBy: [{ category: { name: "asc" } }, { name: "asc" }, { id: "asc" }], ...skipTake(page), select: { id: true, slug: true, name: true, categoryId: true, category: { select: { name: true } }, _count: { select: { families: true } } } }),
    db.subcategory.count({ where }),
  ]);
  const counts = await variantCounts(db, "subcategoryId", rows.map((r) => r.id));
  return paged(rows.map((r) => ({ id: r.id, slug: r.slug, name: r.name, categoryId: r.categoryId, categoryName: r.category.name, familyCount: r._count.families, productCount: counts.get(r.id) ?? 0 })), total, page);
}

export interface CategoryDetail extends CategoryRow {
  createdAt: Date;
  subcategories: SubcategoryRow[];
}

export async function getCategory(db: Db, id: string): Promise<CategoryDetail | null> {
  const row = await db.category.findUnique({ where: { id }, select: { id: true, slug: true, name: true, description: true, createdAt: true, updatedAt: true, _count: { select: { subcategories: true, families: true } } } });
  if (!row) return null;
  const subs = await listSubcategories(db, { categoryId: id }, { page: 1, pageSize: 100 });
  const counts = await variantCounts(db, "categoryId", [id]);
  return { ...row, subcategoryCount: row._count.subcategories, familyCount: row._count.families, productCount: counts.get(id) ?? 0, subcategories: subs.items };
}

export async function createCategory(client: PrismaClient, actor: AuditActor, input: { slug: string; name: string; description: string | null }) {
  try {
    return await inTransaction(client, async (tx) => {
      const row = await tx.category.create({ data: input, select: { id: true, slug: true, name: true } });
      await appendAudit(tx, actor, { action: "category.create", entityType: "Category", entityId: row.id, metadata: { slug: row.slug, name: row.name } });
      return row;
    });
  } catch (e) {
    if (isUniqueViolation(e, "slug")) throw conflict("That slug");
    throw e;
  }
}

export function updateCategory(client: PrismaClient, actor: AuditActor, id: string, patch: { name?: string; description?: string | null }) {
  return inTransaction(client, async (tx) => {
    const cur = await tx.category.findUnique({ where: { id }, select: { id: true, name: true, description: true } });
    if (!cur) throw notFound("The category");
    const diff = diffFields(cur, patch, ["name", "description"]);
    if (Object.keys(diff).length === 0) return { id, changed: false };
    await tx.category.update({ where: { id }, data: patch, select: { id: true } });
    await appendAudit(tx, actor, { action: "category.update", entityType: "Category", entityId: id, metadata: { changes: diff } });
    return { id, changed: true };
  });
}

/** A category with subcategories or product families cannot be deleted: there is no reassignment workflow, so nothing is orphaned. */
export function deleteCategory(client: PrismaClient, actor: AuditActor, id: string) {
  return inTransaction(client, async (tx) => {
    const cur = await tx.category.findUnique({ where: { id }, select: { id: true, slug: true, name: true, _count: { select: { subcategories: true, families: true } } } });
    if (!cur) throw notFound("The category");
    if (cur._count.families > 0 || cur._count.subcategories > 0) {
      throw new AdminRuleError("in_use", `This category still has ${cur._count.subcategories} subcategories and ${cur._count.families} product families. Remove or move them first.`);
    }
    await tx.category.delete({ where: { id } });
    await appendAudit(tx, actor, { action: "category.delete", entityType: "Category", entityId: id, metadata: { slug: cur.slug, name: cur.name } });
    return { id };
  });
}

export async function createSubcategory(client: PrismaClient, actor: AuditActor, input: { categoryId: string; slug: string; name: string }) {
  try {
    return await inTransaction(client, async (tx) => {
      if (!(await tx.category.findUnique({ where: { id: input.categoryId }, select: { id: true } }))) throw notFound("The category");
      const row = await tx.subcategory.create({ data: input, select: { id: true, slug: true, name: true, categoryId: true } });
      await appendAudit(tx, actor, { action: "subcategory.create", entityType: "Subcategory", entityId: row.id, metadata: { categoryId: row.categoryId, slug: row.slug, name: row.name } });
      return row;
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw conflict("That slug in this category");
    throw e;
  }
}

export function updateSubcategory(client: PrismaClient, actor: AuditActor, id: string, patch: { name: string }) {
  return inTransaction(client, async (tx) => {
    const cur = await tx.subcategory.findUnique({ where: { id }, select: { id: true, name: true } });
    if (!cur) throw notFound("The subcategory");
    const diff = diffFields(cur, patch, ["name"]);
    if (Object.keys(diff).length === 0) return { id, changed: false };
    await tx.subcategory.update({ where: { id }, data: patch, select: { id: true } });
    await appendAudit(tx, actor, { action: "subcategory.update", entityType: "Subcategory", entityId: id, metadata: { changes: diff } });
    return { id, changed: true };
  });
}

export function deleteSubcategory(client: PrismaClient, actor: AuditActor, id: string) {
  return inTransaction(client, async (tx) => {
    const cur = await tx.subcategory.findUnique({ where: { id }, select: { id: true, slug: true, name: true, categoryId: true, _count: { select: { families: true } } } });
    if (!cur) throw notFound("The subcategory");
    if (cur._count.families > 0) throw new AdminRuleError("in_use", `This subcategory is used by ${cur._count.families} product ${cur._count.families === 1 ? "family" : "families"}. Move them first.`);
    await tx.subcategory.delete({ where: { id } });
    await appendAudit(tx, actor, { action: "subcategory.delete", entityType: "Subcategory", entityId: id, metadata: { categoryId: cur.categoryId, slug: cur.slug, name: cur.name } });
    return { id };
  });
}

// =============================== products (variants) ===============================

export type ProductSort = "name" | "updated" | "sku" | "status" | "publisher";
export const PRODUCT_SORTS: readonly ProductSort[] = ["name", "updated", "sku", "status", "publisher"];

export interface ProductFilter {
  q?: string;
  publisherId?: string;
  categoryId?: string;
  subcategoryId?: string;
  familyId?: string;
  status?: ProductStatus;
  origin?: CatalogueOrigin;
  priceState?: PriceState;
  availability?: Availability;
}

export type Readiness = NotOrderableReason | "ready";

/**
 * The first rule that stops a product being sold, evaluated as if commerce were on. A reference record is reported as
 * such before its (inactive) status, because that is the reason that matters to whoever is looking at it.
 */
function readinessOf(v: Parameters<typeof orderability>[0]): Readiness {
  if (v.origin === "reference") return "reference_only";
  const verdict = orderability(v, true);
  return verdict.orderable ? "ready" : verdict.reason;
}

export interface ProductLine {
  id: string;
  catalogueProductId: string;
  slug: string;
  sku: string | null;
  name: string;
  variantLabel: string | null;
  familyId: string;
  /** The catalogue's own family id (a family has no name). */
  familyCode: string;
  publisher: { id: string; name: string };
  category: { id: string; name: string };
  subcategory: { id: string; name: string } | null;
  status: ProductStatus;
  origin: CatalogueOrigin;
  availability: Availability;
  stockQuantity: number | null;
  price: PriceSet | null;
  priceState: PriceState;
  resaleAuthorised: boolean;
  /** The first rule that stops this being sold, evaluated as if commerce were on ("ready" = none). */
  readiness: Readiness;
  updatedAt: Date;
}

const productLineSelect = {
  ...variantSelect,
  updatedAt: true,
  family: { select: { catalogueFamilyId: true, publisher: { select: { id: true, name: true } }, category: { select: { id: true, name: true, slug: true } }, subcategory: { select: { id: true, name: true } } } },
} satisfies Prisma.ProductVariantSelect;

type ProductLineRow = Prisma.ProductVariantGetPayload<{ select: typeof productLineSelect }>;

async function toProductLines(db: Db, rows: ProductLineRow[]): Promise<ProductLine[]> {
  const stock = await keyStockFor(db, rows.map((r) => r.id));
  return rows.map((row) => {
    const v = toVariant(row, DEFAULT_CURRENCY, stock);
    return {
      id: row.id,
      catalogueProductId: row.catalogueProductId,
      slug: row.slug,
      sku: row.sku,
      name: row.name,
      variantLabel: row.variantLabel,
      familyId: row.familyId,
      familyCode: row.family.catalogueFamilyId,
      publisher: row.family.publisher,
      category: { id: row.family.category.id, name: row.family.category.name },
      subcategory: row.family.subcategory,
      status: row.status,
      origin: row.origin,
      availability: row.availability,
      stockQuantity: v.stockQuantity,
      price: v.price,
      priceState: priceState(v.price),
      resaleAuthorised: v.resaleAuthorised,
      readiness: readinessOf(v),
      updatedAt: row.updatedAt,
    };
  });
}

/** A short list for a parent's detail page (a publisher's, a family's products). Bounded by `take`. */
async function productLines(db: Db, where: Prisma.ProductVariantWhereInput, take: number): Promise<ProductLine[]> {
  return toProductLines(db, await db.productVariant.findMany({ where, select: productLineSelect, orderBy: [{ name: "asc" }, { id: "asc" }], take }));
}

const pricedWhere: Prisma.VariantPriceWhereInput = { currency: DEFAULT_CURRENCY, sellingPriceCents: { not: null }, priceBasis: "licensehub" };
const referenceWhere: Prisma.VariantPriceWhereInput = { currency: DEFAULT_CURRENCY, referencePriceCents: { not: null } };

export function productWhere(f: ProductFilter): Prisma.ProductVariantWhereInput {
  const and: Prisma.ProductVariantWhereInput[] = [];
  if (f.q) {
    and.push({
      OR: [
        { name: { contains: f.q, mode: "insensitive" } },
        { slug: { contains: f.q, mode: "insensitive" } },
        { sku: { contains: f.q, mode: "insensitive" } },
        { catalogueProductId: { contains: f.q, mode: "insensitive" } },
        { family: { publisher: { name: { contains: f.q, mode: "insensitive" } } } },
      ],
    });
  }
  if (f.publisherId) and.push({ family: { publisherId: f.publisherId } });
  if (f.categoryId) and.push({ family: { categoryId: f.categoryId } });
  if (f.subcategoryId) and.push({ family: { subcategoryId: f.subcategoryId } });
  if (f.familyId) and.push({ familyId: f.familyId });
  if (f.status) and.push({ status: f.status });
  if (f.origin) and.push({ origin: f.origin });
  if (f.availability) and.push({ availability: f.availability });
  if (f.priceState === "priced") and.push({ prices: { some: pricedWhere } });
  if (f.priceState === "reference-only") and.push({ NOT: { prices: { some: pricedWhere } } }, { prices: { some: referenceWhere } });
  if (f.priceState === "unpriced") and.push({ NOT: { prices: { some: { OR: [pricedWhere, referenceWhere] } } } });
  return and.length ? { AND: and } : {};
}

function productOrder(sort: ProductSort, dir: SortDir): Prisma.ProductVariantOrderByWithRelationInput[] {
  const first: Prisma.ProductVariantOrderByWithRelationInput =
    sort === "updated" ? { updatedAt: dir } : sort === "sku" ? { sku: { sort: dir, nulls: "last" } } : sort === "status" ? { status: dir } : sort === "publisher" ? { family: { publisher: { name: dir } } } : { name: dir };
  return [first, { id: "asc" }];
}

export async function listProducts(db: Db, f: ProductFilter, page: PageRequest, sort: ProductSort, dir: SortDir): Promise<Paged<ProductLine>> {
  const where = productWhere(f);
  const [rows, total] = await Promise.all([
    db.productVariant.findMany({ where, select: productLineSelect, orderBy: productOrder(sort, dir), ...skipTake(page) }),
    db.productVariant.count({ where }),
  ]);
  return paged(await toProductLines(db, rows), total, page);
}

export interface ProductImageView {
  /** The hosted copy; only given (and only rendered) when the rights record says "authorized". */
  localPath: string | null;
  /** An uploaded file (/media/<id>), whatever its rights: for the administrator's own preview only, never for customers. */
  hostedPath: string | null;
  sourceUrl: string | null;
  alt: string | null;
  role: string | null;
  rights: "authorized" | "unverified";
  rightsRef: string | null;
}

/** Reads the stored image JSON defensively: anything that is not clearly "authorized" is treated as unverified. */
export function readImages(json: unknown): ProductImageView[] {
  if (!Array.isArray(json)) return [];
  return json.slice(0, 50).flatMap((raw): ProductImageView[] => {
    if (!raw || typeof raw !== "object") return [];
    const r = raw as Record<string, unknown>;
    const text = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 500) : null);
    const authorized = r.rights === "authorized";
    const localPath = text(r.localPath);
    return [{ hostedPath: localPath && /^\/media\/[A-Za-z0-9]+$/.test(localPath) ? localPath : null, localPath: authorized && localPath?.startsWith("/") && !localPath.startsWith("//") ? localPath : null, sourceUrl: text(r.url), alt: text(r.alt), role: text(r.role), rights: authorized ? "authorized" : "unverified", rightsRef: text(r.rightsRef) }];
  });
}

export interface ProductDetail {
  id: string;
  catalogueProductId: string;
  slug: string;
  slugAliases: string[];
  sku: string | null;
  name: string;
  variantLabel: string | null;
  shortDescription: string | null;
  description: string | null;
  features: string[];
  platforms: string[];
  licenceType: "subscription" | "perpetual" | "second_hand" | null;
  termMonths: number | null;
  devices: number | null;
  devicesUnlimited: boolean;
  users: number | null;
  region: string | null;
  taxClass: "standard" | "reduced" | "zero" | "exempt" | "unknown";
  bestSeller: boolean;
  lowStockThreshold: number | null;
  status: ProductStatus;
  origin: CatalogueOrigin;
  availability: Availability;
  stockQuantity: number | null;
  images: ProductImageView[];
  sourceName: string | null;
  sourceUrl: string | null;
  sourceImportedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  family: { id: string; catalogueFamilyId: string; publisher: { id: string; name: string }; category: { id: string; name: string }; subcategory: { id: string; name: string } | null };
  prices: { currency: string; referencePriceCents: number | null; sellingPriceCents: number | null; listPriceCents: number | null; priceBasis: "licensehub" | "publisher_reference" | null; taxInclusive: boolean; validFrom: Date }[];
  mappings: { id: string; supplier: { id: string; name: string; active: boolean; agreementConfirmed: boolean }; supplierSku: string; mappingStatus: "unmapped" | "mapped" | "rejected" }[];
  licenceStock: Record<string, number>;
  resaleAuthorised: boolean;
  readiness: Readiness;
  priceState: PriceState;
}

export async function getProductDetail(db: Db, id: string): Promise<ProductDetail | null> {
  const row = await db.productVariant.findUnique({
    where: { id },
    select: {
      ...variantSelect,
      shortDescription: true, description: true, features: true, bestSeller: true, lowStockThreshold: true, images: true, sourceName: true, sourceUrl: true, sourceImportedAt: true, createdAt: true, updatedAt: true,
      slugAliases: { select: { slug: true }, orderBy: { slug: "asc" }, take: 50 },
      family: { select: { id: true, catalogueFamilyId: true, publisher: { select: { id: true, name: true } }, category: { select: { id: true, name: true, slug: true } }, subcategory: { select: { id: true, name: true } } } },
      prices: { select: { currency: true, referencePriceCents: true, sellingPriceCents: true, listPriceCents: true, priceBasis: true, taxInclusive: true, validFrom: true }, orderBy: { currency: "asc" } },
      supplierProducts: { select: { id: true, supplierId: true, supplierSku: true, variantId: true, mappingStatus: true, supplier: { select: { id: true, name: true, type: true, active: true, agreementConfirmed: true } } }, take: 50 },
    },
  });
  if (!row) return null;
  const groups = await db.licenceInventory.groupBy({ by: ["status"], where: { variantId: id }, _count: { _all: true } });
  const v = toVariant(row, DEFAULT_CURRENCY, new Map());
  return {
    id: row.id, catalogueProductId: row.catalogueProductId, slug: row.slug, slugAliases: row.slugAliases.map((a) => a.slug), sku: row.sku, name: row.name, variantLabel: row.variantLabel,
    shortDescription: row.shortDescription, description: row.description, features: row.features, platforms: row.platforms, licenceType: row.licenceType, termMonths: row.termMonths,
    devices: row.devices, devicesUnlimited: row.devicesUnlimited, users: row.users, region: row.region, taxClass: row.taxClass, bestSeller: row.bestSeller, lowStockThreshold: row.lowStockThreshold, status: row.status, origin: row.origin,
    availability: row.availability, stockQuantity: row.stockQuantity, images: readImages(row.images), sourceName: row.sourceName, sourceUrl: row.sourceUrl, sourceImportedAt: row.sourceImportedAt,
    createdAt: row.createdAt, updatedAt: row.updatedAt,
    family: { id: row.family.id, catalogueFamilyId: row.family.catalogueFamilyId, publisher: row.family.publisher, category: { id: row.family.category.id, name: row.family.category.name }, subcategory: row.family.subcategory },
    prices: row.prices,
    mappings: row.supplierProducts.map((sp) => ({ id: sp.id, supplier: { id: sp.supplier.id, name: sp.supplier.name, active: sp.supplier.active, agreementConfirmed: sp.supplier.agreementConfirmed }, supplierSku: sp.supplierSku, mappingStatus: sp.mappingStatus })),
    licenceStock: Object.fromEntries(groups.map((g) => [g.status, g._count._all])),
    resaleAuthorised: v.resaleAuthorised,
    readiness: readinessOf(v),
    priceState: priceState(v.price),
  };
}

export interface ProductPatch {
  name?: string;
  variantLabel?: string | null;
  sku?: string | null;
  shortDescription?: string | null;
  description?: string | null;
  features?: string[];
  platforms?: string[];
  licenceType?: "subscription" | "perpetual" | "second_hand" | null;
  termMonths?: number | null;
  devices?: number | null;
  devicesUnlimited?: boolean;
  users?: number | null;
  region?: string | null;
  taxClass?: "standard" | "reduced" | "zero" | "exempt" | "unknown";
  bestSeller?: boolean;
  /** Available keys at or below which the product is "low stock". Null = the default. */
  lowStockThreshold?: number | null;
  status?: ProductStatus;
}

const CONTENT_FIELDS = ["name", "variantLabel", "sku", "shortDescription", "description", "features", "platforms", "licenceType", "termMonths", "devices", "devicesUnlimited", "users", "region", "taxClass", "bestSeller", "lowStockThreshold"] as const;

/** Updates a product's descriptive fields and (with approval where required) its status, with audit records. */
export async function updateProduct(client: PrismaClient, actor: AuditActor, id: string, patch: ProductPatch, opts: { canApprove: boolean }) {
  try {
    return await inTransaction(client, async (tx) => {
      const cur = await tx.productVariant.findUnique({
        where: { id },
        select: { id: true, name: true, variantLabel: true, sku: true, shortDescription: true, description: true, features: true, platforms: true, licenceType: true, termMonths: true, devices: true, devicesUnlimited: true, users: true, region: true, taxClass: true, bestSeller: true, lowStockThreshold: true, status: true, origin: true },
      });
      if (!cur) throw notFound("The product");
      const { status, ...content } = patch;
      let statusChanged = false;
      if (status !== undefined && status !== cur.status) {
        const { needsApproval } = checkStatusChange(cur, status);
        if (needsApproval && !opts.canApprove) throw new AdminRuleError("forbidden", "Activating a product is an approval and needs the catalogue:approve permission.");
        statusChanged = true;
      }
      const diff = diffFields(cur as Record<string, unknown>, content as Record<string, unknown>, CONTENT_FIELDS);
      if (!statusChanged && Object.keys(diff).length === 0) return { id, changed: false };
      await tx.productVariant.update({ where: { id }, data: { ...content, ...(statusChanged ? { status } : {}) }, select: { id: true } });
      if (Object.keys(diff).length) await appendAudit(tx, actor, { action: "product.update", entityType: "ProductVariant", entityId: id, metadata: { changes: diff } });
      if (statusChanged) await appendAudit(tx, actor, { action: "product.status", entityType: "ProductVariant", entityId: id, metadata: { from: cur.status, to: status, origin: cur.origin } });
      return { id, changed: true };
    });
  } catch (e) {
    if (isUniqueViolation(e, "sku")) throw conflict("That SKU");
    throw e;
  }
}

/** Sets LicenseHub's availability for a variant, only as far as the domain allows (admin/rules.ts). */
export function setProductAvailability(client: PrismaClient, actor: AuditActor, id: string, next: Availability) {
  return inTransaction(client, async (tx) => {
    const row = await tx.productVariant.findUnique({ where: { id }, select: variantSelect });
    if (!row) throw notFound("The product");
    const v = toVariant(row, DEFAULT_CURRENCY, new Map());
    checkAvailabilityChange({ origin: v.origin, resaleAuthorised: v.resaleAuthorised }, next);
    if (row.availability === next) return { id, changed: false };
    await tx.productVariant.update({ where: { id }, data: { availability: next }, select: { id: true } });
    await appendAudit(tx, actor, { action: "product.availability", entityType: "ProductVariant", entityId: id, metadata: { from: row.availability, to: next } });
    return { id, changed: true };
  });
}

/**
 * Writes the price row of one currency. The selling price is LicenseHub's (`priceBasis` is set here, never taken from the
 * client). An all-empty price clears the row. The previous amounts go into the audit record, so a change is never silent.
 */
export function setProductPrice(client: PrismaClient, actor: AuditActor, id: string, input: PriceInput, now: Date) {
  return inTransaction(client, async (tx) => {
    const variant = await tx.productVariant.findUnique({ where: { id }, select: { id: true, origin: true } });
    if (!variant) throw notFound("The product");
    checkPriceChange(variant, input);
    const existing = await tx.variantPrice.findUnique({ where: { variantId_currency: { variantId: id, currency: input.currency } }, select: { id: true, referencePriceCents: true, sellingPriceCents: true, listPriceCents: true, taxInclusive: true } });
    const empty = input.referencePriceCents === null && input.sellingPriceCents === null && input.listPriceCents === null;
    if (empty) {
      if (!existing) return { id, currency: input.currency, changed: false };
      await tx.variantPrice.delete({ where: { id: existing.id } });
      await appendAudit(tx, actor, { action: "price.clear", entityType: "ProductVariant", entityId: id, metadata: { currency: input.currency, from: { referencePriceCents: existing.referencePriceCents, sellingPriceCents: existing.sellingPriceCents, listPriceCents: existing.listPriceCents } } });
      return { id, currency: input.currency, changed: true };
    }
    const diff = diffFields(existing ?? { referencePriceCents: null, sellingPriceCents: null, listPriceCents: null, taxInclusive: false }, input, ["referencePriceCents", "sellingPriceCents", "listPriceCents", "taxInclusive"]);
    if (existing && Object.keys(diff).length === 0) return { id, currency: input.currency, changed: false };
    const data = { referencePriceCents: input.referencePriceCents, sellingPriceCents: input.sellingPriceCents, listPriceCents: input.listPriceCents, taxInclusive: input.taxInclusive, priceBasis: input.sellingPriceCents === null ? null : ("licensehub" as const), validFrom: now };
    await tx.variantPrice.upsert({ where: { variantId_currency: { variantId: id, currency: input.currency } }, create: { variantId: id, currency: input.currency, ...data }, update: data, select: { id: true } });
    await appendAudit(tx, actor, { action: "price.set", entityType: "ProductVariant", entityId: id, metadata: { currency: input.currency, created: !existing, changes: diff } });
    return { id, currency: input.currency, changed: true };
  });
}

// =============================== families ===============================

export interface FamilyRow {
  id: string;
  catalogueFamilyId: string;
  publisher: { id: string; name: string };
  category: { id: string; name: string };
  subcategory: { id: string; name: string } | null;
  variantCount: number;
  /** A few variant names so a family can be recognised: a family has no name of its own. */
  sampleNames: string[];
  updatedAt: Date;
}

export async function listFamilies(db: Db, f: { q?: string; publisherId?: string; categoryId?: string }, page: PageRequest, sort: "name" | "publisher" | "updated", dir: SortDir): Promise<Paged<FamilyRow>> {
  const where: Prisma.ProductFamilyWhereInput = {
    ...(f.publisherId ? { publisherId: f.publisherId } : {}),
    ...(f.categoryId ? { categoryId: f.categoryId } : {}),
    ...(f.q ? { OR: [{ catalogueFamilyId: { contains: f.q, mode: "insensitive" } }, { variants: { some: { name: { contains: f.q, mode: "insensitive" } } } }, { publisher: { name: { contains: f.q, mode: "insensitive" } } }] } : {}),
  };
  const orderBy: Prisma.ProductFamilyOrderByWithRelationInput[] = [sort === "publisher" ? { publisher: { name: dir } } : sort === "updated" ? { updatedAt: dir } : { catalogueFamilyId: dir }, { id: "asc" }];
  const [rows, total] = await Promise.all([
    db.productFamily.findMany({
      where, orderBy, ...skipTake(page),
      select: {
        id: true, catalogueFamilyId: true, updatedAt: true,
        publisher: { select: { id: true, name: true } }, category: { select: { id: true, name: true } }, subcategory: { select: { id: true, name: true } },
        variants: { select: { name: true }, orderBy: { name: "asc" }, take: 3 },
        _count: { select: { variants: true } },
      },
    }),
    db.productFamily.count({ where }),
  ]);
  return paged(rows.map((r) => ({ id: r.id, catalogueFamilyId: r.catalogueFamilyId, publisher: r.publisher, category: r.category, subcategory: r.subcategory, variantCount: r._count.variants, sampleNames: r.variants.map((v) => v.name), updatedAt: r.updatedAt })), total, page);
}

export interface FamilyDetail extends FamilyRow {
  createdAt: Date;
  variants: ProductLine[];
}

export async function getFamily(db: Db, id: string): Promise<FamilyDetail | null> {
  const row = await db.productFamily.findUnique({
    where: { id },
    select: { id: true, catalogueFamilyId: true, createdAt: true, updatedAt: true, publisher: { select: { id: true, name: true } }, category: { select: { id: true, name: true } }, subcategory: { select: { id: true, name: true } }, _count: { select: { variants: true } } },
  });
  if (!row) return null;
  const variants = await productLines(db, { familyId: id }, 100);
  return { id: row.id, catalogueFamilyId: row.catalogueFamilyId, publisher: row.publisher, category: row.category, subcategory: row.subcategory, variantCount: row._count.variants, sampleNames: variants.slice(0, 3).map((v) => v.name), createdAt: row.createdAt, updatedAt: row.updatedAt, variants };
}

export function updateFamily(client: PrismaClient, actor: AuditActor, id: string, patch: { publisherId?: string; categoryId?: string; subcategoryId?: string | null }) {
  return inTransaction(client, async (tx) => {
    const cur = await tx.productFamily.findUnique({ where: { id }, select: { id: true, publisherId: true, categoryId: true, subcategoryId: true } });
    if (!cur) throw notFound("The product family");
    const next = { publisherId: patch.publisherId ?? cur.publisherId, categoryId: patch.categoryId ?? cur.categoryId, subcategoryId: patch.subcategoryId === undefined ? cur.subcategoryId : patch.subcategoryId };
    if (patch.categoryId !== undefined && patch.categoryId !== cur.categoryId && patch.subcategoryId === undefined && cur.subcategoryId !== null) {
      throw new AdminRuleError("invalid_hierarchy", "The category is changing: choose a subcategory in the new category, or clear the subcategory.");
    }
    if (!(await tx.publisher.findUnique({ where: { id: next.publisherId }, select: { id: true } }))) throw notFound("The publisher");
    if (!(await tx.category.findUnique({ where: { id: next.categoryId }, select: { id: true } }))) throw notFound("The category");
    if (next.subcategoryId) {
      const sub = await tx.subcategory.findUnique({ where: { id: next.subcategoryId }, select: { categoryId: true } });
      if (!sub) throw notFound("The subcategory");
      checkSubcategoryBelongs(next.categoryId, sub);
    }
    const diff = diffFields(cur, next, ["publisherId", "categoryId", "subcategoryId"]);
    if (Object.keys(diff).length === 0) return { id, changed: false };
    await tx.productFamily.update({ where: { id }, data: next, select: { id: true } });
    await appendAudit(tx, actor, { action: "family.update", entityType: "ProductFamily", entityId: id, metadata: { changes: diff } });
    return { id, changed: true };
  });
}

// =============================== creating and duplicating products ===============================

export interface ProductCreate {
  name: string;
  slug: string;
  publisherId: string;
  categoryId: string;
  subcategoryId: string | null;
  variantLabel: string | null;
  shortDescription: string | null;
  description: string | null;
  platforms: string[];
  licenceType: "subscription" | "perpetual" | "second_hand" | null;
  termMonths: number | null;
  region: string | null;
}

/**
 * Creates a family with one variant, as a DRAFT commercial record with no price and unknown availability. Nothing about
 * it is sellable: it still needs a price (pricing:write), availability that a mapped supplier covers, stock, and approval
 * to go active. The server owns origin, status, availability and the catalogue ids; the client sends none of them.
 */
export async function createProduct(client: PrismaClient, actor: AuditActor, input: ProductCreate) {
  try {
    return await inTransaction(client, async (tx) => {
      const [publisher, category, subcategory] = await Promise.all([
        tx.publisher.findUnique({ where: { id: input.publisherId }, select: { id: true } }),
        tx.category.findUnique({ where: { id: input.categoryId }, select: { id: true } }),
        input.subcategoryId ? tx.subcategory.findUnique({ where: { id: input.subcategoryId }, select: { categoryId: true } }) : Promise.resolve(null),
      ]);
      if (!publisher) throw notFound("The publisher");
      if (!category) throw notFound("The category");
      if (input.subcategoryId && !subcategory) throw notFound("The subcategory");
      checkSubcategoryBelongs(input.categoryId, subcategory);
      if (await tx.productSlugAlias.findUnique({ where: { slug: input.slug }, select: { slug: true } })) throw conflict("That slug");
      const ids = randomUUID();
      const family = await tx.productFamily.create({ data: { catalogueFamilyId: `admin-${ids}`, publisherId: input.publisherId, categoryId: input.categoryId, subcategoryId: input.subcategoryId }, select: { id: true } });
      const row = await tx.productVariant.create({
        data: {
          catalogueProductId: `admin-${ids}`,
          familyId: family.id,
          slug: input.slug,
          name: input.name,
          variantLabel: input.variantLabel,
          shortDescription: input.shortDescription,
          description: input.description,
          platforms: input.platforms,
          licenceType: input.licenceType,
          termMonths: input.termMonths,
          region: input.region,
          status: "draft",
          origin: "commercial",
          availability: "unknown",
          sourceName: "LicenseHub administration",
        },
        select: { id: true, slug: true, name: true },
      });
      await appendAudit(tx, actor, { action: "product.create", entityType: "ProductVariant", entityId: row.id, metadata: { slug: row.slug, name: row.name, publisherId: input.publisherId, categoryId: input.categoryId } });
      return row;
    });
  } catch (e) {
    if (isUniqueViolation(e, "slug")) throw conflict("That slug");
    throw e;
  }
}

/**
 * Copies a product's descriptive content into a new DRAFT in the same family. SKU, prices, availability, stock, images,
 * supplier links, featured/best-seller flags and provenance are NOT copied: each is a fact about the original that the
 * copy has not earned. The copy is a commercial draft that must be priced, stocked and approved like any new product.
 */
export async function duplicateProduct(client: PrismaClient, actor: AuditActor, id: string) {
  return inTransaction(client, async (tx) => {
    const src = await tx.productVariant.findUnique({
      where: { id },
      select: { familyId: true, slug: true, name: true, variantLabel: true, shortDescription: true, description: true, features: true, platforms: true, edition: true, kind: true, architecture: true, licenceType: true, termMonths: true, devices: true, devicesUnlimited: true, users: true, region: true, taxClass: true },
    });
    if (!src) throw notFound("The product");
    let slug = `${src.slug}-copy`.slice(0, 80);
    for (let n = 2; await tx.productVariant.findUnique({ where: { slug }, select: { id: true } }); n++) slug = `${src.slug.slice(0, 70)}-copy-${n}`;
    const row = await tx.productVariant.create({
      data: { ...src, slug, variantLabel: src.variantLabel ? `${src.variantLabel} (copy)` : "Copy", catalogueProductId: `admin-${randomUUID()}`, status: "draft", origin: "commercial", availability: "unknown", sourceName: "LicenseHub administration" },
      select: { id: true, slug: true, name: true },
    });
    await appendAudit(tx, actor, { action: "product.duplicate", entityType: "ProductVariant", entityId: row.id, metadata: { copiedFrom: id, slug: row.slug } });
    return row;
  });
}

// =============================== promoting a reference product ===============================

/** The slug typed back by the administrator is the explicit confirmation: it must name the product being changed. */
function checkConfirmation(confirm: string, slug: string): void {
  if (confirm !== slug) throw new AdminRuleError("not_permitted", "The confirmation does not match the product's slug, so nothing was changed.");
}

/**
 * Reference -> commercial, IN PLACE. The record keeps its id, slug, aliases, family and catalogue metadata, so there is no
 * second listing. It becomes a commercial DRAFT: still invisible to customers, with no price, stock or resale authorisation,
 * each of which is added deliberately afterwards. Needs catalogue:approve (the caller checks). Audited as product.promote.
 */
export function promoteProduct(client: PrismaClient, actor: AuditActor, id: string, confirm: string) {
  return inTransaction(client, async (tx) => {
    const cur = await tx.productVariant.findUnique({ where: { id }, select: { id: true, slug: true, origin: true, status: true } });
    if (!cur) throw notFound("The product");
    if (cur.origin === "commercial") throw new AdminRuleError("conflict", "This product is already commercial.");
    checkConfirmation(confirm, cur.slug);
    await tx.productVariant.update({ where: { id }, data: { origin: "commercial", status: "draft" }, select: { id: true } });
    await appendAudit(tx, actor, { action: "product.promote", entityType: "ProductVariant", entityId: id, metadata: { slug: cur.slug, from: { origin: cur.origin, status: cur.status }, to: { origin: "commercial", status: "draft" } } });
    return { id, origin: "commercial" as const, status: "draft" as const };
  });
}

/**
 * Commercial -> reference again, allowed only while nothing depends on the product being commercial: no order has ever
 * included it, it holds no licence keys, sits in no cart, has no supplier mapping and carries no LicenseHub price.
 * Otherwise it is refused with the reason (discontinue it instead). The record returns to inactive reference information.
 */
export function demoteProduct(client: PrismaClient, actor: AuditActor, id: string, confirm: string) {
  return inTransaction(client, async (tx) => {
    const cur = await tx.productVariant.findUnique({ where: { id }, select: { id: true, slug: true, origin: true, status: true } });
    if (!cur) throw notFound("The product");
    if (cur.origin !== "commercial") throw new AdminRuleError("conflict", "This product is not commercial.");
    checkConfirmation(confirm, cur.slug);
    const [orders, keys, carts, mappings, prices] = await Promise.all([
      tx.orderItem.count({ where: { variantId: id } }),
      tx.licenceInventory.count({ where: { variantId: id } }),
      tx.cartItem.count({ where: { variantId: id } }),
      tx.supplierProduct.count({ where: { variantId: id } }),
      tx.variantPrice.count({ where: { variantId: id, sellingPriceCents: { not: null } } }),
    ]);
    const blockers = [orders && `${orders} order line(s)`, keys && `${keys} licence key(s)`, carts && `${carts} cart line(s)`, mappings && `${mappings} supplier mapping(s)`, prices && "a LicenseHub price"].filter(Boolean);
    if (blockers.length) throw new AdminRuleError("in_use", `It cannot go back to reference: it still has ${blockers.join(", ")}. Discontinue it instead.`);
    await tx.productVariant.update({ where: { id }, data: { origin: "reference", status: "inactive", availability: "unknown" }, select: { id: true } });
    await appendAudit(tx, actor, { action: "product.demote", entityType: "ProductVariant", entityId: id, metadata: { slug: cur.slug, from: { origin: cur.origin, status: cur.status }, to: { origin: "reference", status: "inactive" } } });
    return { id, origin: "reference" as const, status: "inactive" as const };
  });
}

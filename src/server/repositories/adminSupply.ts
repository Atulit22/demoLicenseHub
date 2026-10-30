// Supply-side administration persistence: suppliers, the mapping of a supplier's SKU to a LicenseHub product, the
// supplier cost history and the pricing overview that sets cost, selling price and publisher reference price side by
// side without ever mixing them. Reads are paged; writes run with their audit record in one transaction.
//
// There is no supplier credential storage in this build: nothing here reads, writes or returns a credential.

import type { Db, PrismaClient } from "../db/prisma";
import { inTransaction, isUniqueViolation, Prisma } from "../db/prisma";
import { diffFields } from "../admin/audit";
import { paged, skipTake, type PageRequest, type Paged, type SortDir } from "../admin/paging";
import { AdminRuleError, checkMapping } from "../admin/rules";
import type { SupplierType, MappingStatus } from "../commerce/supplier";
import { margin, priceState, type Availability, type Margin, type PriceSet, type PriceState } from "../commerce/variant";
import type { CatalogueOrigin, ProductStatus } from "../commerce/status";
import { appendAudit, type AuditActor } from "./adminAudit";
import { DEFAULT_CURRENCY, toVariant, variantSelect } from "./products";
import { productWhere, type ProductFilter, type ProductSort } from "./adminCatalogue";

const notFound = (what: string) => new AdminRuleError("not_found", `${what} was not found.`);

// =============================== suppliers ===============================

export interface SupplierRow {
  id: string;
  slug: string;
  name: string;
  type: SupplierType;
  active: boolean;
  agreementConfirmed: boolean;
  mappings: { total: number; mapped: number; unmapped: number; rejected: number };
  updatedAt: Date;
}

async function mappingCounts(db: Db, supplierIds: string[]): Promise<Map<string, SupplierRow["mappings"]>> {
  const out = new Map<string, SupplierRow["mappings"]>();
  if (supplierIds.length === 0) return out;
  const groups = await db.supplierProduct.groupBy({ by: ["supplierId", "mappingStatus"], where: { supplierId: { in: supplierIds } }, _count: { _all: true } });
  for (const g of groups) {
    const cur = out.get(g.supplierId) ?? { total: 0, mapped: 0, unmapped: 0, rejected: 0 };
    cur.total += g._count._all;
    cur[g.mappingStatus] += g._count._all;
    out.set(g.supplierId, cur);
  }
  return out;
}

export async function listSuppliers(db: Db, f: { q?: string; active?: boolean; type?: SupplierType }, page: PageRequest, sort: "name" | "updated", dir: SortDir): Promise<Paged<SupplierRow>> {
  const where: Prisma.SupplierWhereInput = {
    ...(f.active !== undefined ? { active: f.active } : {}),
    ...(f.type ? { type: f.type } : {}),
    ...(f.q ? { OR: [{ name: { contains: f.q, mode: "insensitive" } }, { slug: { contains: f.q, mode: "insensitive" } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    db.supplier.findMany({ where, orderBy: [sort === "updated" ? { updatedAt: dir } : { name: dir }, { id: "asc" }], ...skipTake(page), select: { id: true, slug: true, name: true, type: true, active: true, agreementConfirmed: true, updatedAt: true } }),
    db.supplier.count({ where }),
  ]);
  const counts = await mappingCounts(db, rows.map((r) => r.id));
  return paged(rows.map((r) => ({ ...r, mappings: counts.get(r.id) ?? { total: 0, mapped: 0, unmapped: 0, rejected: 0 } })), total, page);
}

export async function supplierOptions(db: Db): Promise<{ id: string; name: string }[]> {
  return db.supplier.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" }, take: 500 });
}

export async function getSupplier(db: Db, id: string): Promise<(SupplierRow & { createdAt: Date; licenceKeys: number }) | null> {
  const row = await db.supplier.findUnique({ where: { id }, select: { id: true, slug: true, name: true, type: true, active: true, agreementConfirmed: true, createdAt: true, updatedAt: true, _count: { select: { inventory: true } } } });
  if (!row) return null;
  const counts = await mappingCounts(db, [id]);
  const { _count, ...rest } = row;
  return { ...rest, mappings: counts.get(id) ?? { total: 0, mapped: 0, unmapped: 0, rejected: 0 }, licenceKeys: _count.inventory };
}

export async function createSupplier(client: PrismaClient, actor: AuditActor, input: { slug: string; name: string; type: SupplierType }) {
  try {
    return await inTransaction(client, async (tx) => {
      // A new supplier is inactive and has no agreement on file: it authorises nothing until that is recorded on purpose.
      const row = await tx.supplier.create({ data: { ...input, active: false, agreementConfirmed: false }, select: { id: true, slug: true, name: true, type: true } });
      await appendAudit(tx, actor, { action: "supplier.create", entityType: "Supplier", entityId: row.id, metadata: { slug: row.slug, name: row.name, type: row.type } });
      return row;
    });
  } catch (e) {
    if (isUniqueViolation(e, "slug")) throw new AdminRuleError("conflict", "That slug is already in use.");
    throw e;
  }
}

export interface SupplierPatch {
  name?: string;
  type?: SupplierType;
  active?: boolean;
  /** Attests that the written resale agreement is on file. Recorded in the audit log with the administrator who said so. */
  agreementConfirmed?: boolean;
}

export function updateSupplier(client: PrismaClient, actor: AuditActor, id: string, patch: SupplierPatch) {
  return inTransaction(client, async (tx) => {
    const cur = await tx.supplier.findUnique({ where: { id }, select: { id: true, name: true, type: true, active: true, agreementConfirmed: true } });
    if (!cur) throw notFound("The supplier");
    const { agreementConfirmed, ...rest } = patch;
    const diff = diffFields(cur, rest, ["name", "type", "active"]);
    const agreementChanged = agreementConfirmed !== undefined && agreementConfirmed !== cur.agreementConfirmed;
    if (Object.keys(diff).length === 0 && !agreementChanged) return { id, changed: false };
    await tx.supplier.update({ where: { id }, data: { ...rest, ...(agreementChanged ? { agreementConfirmed } : {}) }, select: { id: true } });
    if (Object.keys(diff).length) await appendAudit(tx, actor, { action: "supplier.update", entityType: "Supplier", entityId: id, metadata: { changes: diff } });
    if (agreementChanged) await appendAudit(tx, actor, { action: "supplier.agreement", entityType: "Supplier", entityId: id, metadata: { from: cur.agreementConfirmed, to: agreementConfirmed, attestedBy: actor.adminEmail } });
    return { id, changed: true };
  });
}

// =============================== supplier mappings ===============================

export type Authorisation = "authorised" | "agreement_missing" | "supplier_inactive" | "not_mapped" | "rejected" | "not_commercial";

export interface MappingRow {
  id: string;
  supplier: { id: string; name: string; active: boolean; agreementConfirmed: boolean };
  supplierSku: string;
  supplierName: string | null;
  variant: { id: string; name: string; slug: string; origin: CatalogueOrigin } | null;
  mappingStatus: MappingStatus;
  authorisation: Authorisation;
  cost: { costCents: number; currency: string; validFrom: Date } | null;
  availability: { status: Availability; quantity: number | null; observedAt: Date } | null;
  updatedAt: Date;
}

const mappingSelect = (now: Date) =>
  ({
    id: true, supplierSku: true, supplierName: true, mappingStatus: true, updatedAt: true,
    supplier: { select: { id: true, name: true, active: true, agreementConfirmed: true } },
    variant: { select: { id: true, name: true, slug: true, origin: true } },
    costs: { select: { costCents: true, currency: true, validFrom: true }, where: { validFrom: { lte: now } }, orderBy: { validFrom: "desc" as const }, take: 1 },
    availability: { select: { status: true, quantity: true, observedAt: true }, orderBy: { observedAt: "desc" as const }, take: 1 },
  }) satisfies Prisma.SupplierProductSelect;

type MappingDbRow = Prisma.SupplierProductGetPayload<{ select: ReturnType<typeof mappingSelect> }>;

/** Why a mapping does or does not make its product resellable, in the same order as commerce/supplier.ts decides it. */
export function authorisationOf(m: Pick<MappingDbRow, "mappingStatus" | "supplier" | "variant">): Authorisation {
  if (m.mappingStatus === "rejected") return "rejected";
  if (m.mappingStatus !== "mapped" || !m.variant) return "not_mapped";
  if (m.variant.origin !== "commercial") return "not_commercial";
  if (!m.supplier.active) return "supplier_inactive";
  if (!m.supplier.agreementConfirmed) return "agreement_missing";
  return "authorised";
}

const toMapping = (r: MappingDbRow): MappingRow => ({
  id: r.id, supplier: r.supplier, supplierSku: r.supplierSku, supplierName: r.supplierName, variant: r.variant, mappingStatus: r.mappingStatus, authorisation: authorisationOf(r),
  cost: r.costs[0] ?? null, availability: r.availability[0] ?? null, updatedAt: r.updatedAt,
});

export async function listMappings(db: Db, f: { q?: string; supplierId?: string; mappingStatus?: MappingStatus; variantId?: string }, page: PageRequest, now: Date): Promise<Paged<MappingRow>> {
  const where: Prisma.SupplierProductWhereInput = {
    ...(f.supplierId ? { supplierId: f.supplierId } : {}),
    ...(f.mappingStatus ? { mappingStatus: f.mappingStatus } : {}),
    ...(f.variantId ? { variantId: f.variantId } : {}),
    ...(f.q ? { OR: [{ supplierSku: { contains: f.q, mode: "insensitive" } }, { supplierName: { contains: f.q, mode: "insensitive" } }, { variant: { name: { contains: f.q, mode: "insensitive" } } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    db.supplierProduct.findMany({ where, select: mappingSelect(now), orderBy: [{ updatedAt: "desc" }, { id: "asc" }], ...skipTake(page) }),
    db.supplierProduct.count({ where }),
  ]);
  return paged(rows.map(toMapping), total, page);
}

export interface MappingDetail extends MappingRow {
  costHistory: { id: string; costCents: number; currency: string; validFrom: Date }[];
  availabilityHistory: { status: Availability; quantity: number | null; observedAt: Date }[];
}

export async function getMapping(db: Db, id: string, now: Date): Promise<MappingDetail | null> {
  const row = await db.supplierProduct.findUnique({ where: { id }, select: mappingSelect(now) });
  if (!row) return null;
  const [costHistory, availabilityHistory] = await Promise.all([
    db.supplierCost.findMany({ where: { supplierProductId: id }, select: { id: true, costCents: true, currency: true, validFrom: true }, orderBy: { validFrom: "desc" }, take: 20 }),
    db.supplierAvailability.findMany({ where: { supplierProductId: id }, select: { status: true, quantity: true, observedAt: true }, orderBy: { observedAt: "desc" }, take: 20 }),
  ]);
  return { ...toMapping(row), costHistory, availabilityHistory };
}

export interface MappingInput {
  supplierId: string;
  supplierSku: string;
  supplierName: string | null;
  variantId: string | null;
  mappingStatus: MappingStatus;
}

/** Creates a supplier SKU entry, or updates the existing one with that (supplier, SKU). The domain mapping rules apply. */
export async function saveMapping(client: PrismaClient, actor: AuditActor, input: MappingInput) {
  return inTransaction(client, async (tx) => {
    if (!(await tx.supplier.findUnique({ where: { id: input.supplierId }, select: { id: true } }))) throw notFound("The supplier");
    const variant = input.variantId ? await tx.productVariant.findUnique({ where: { id: input.variantId }, select: { origin: true } }) : null;
    if (input.variantId && !variant) throw notFound("The product");
    checkMapping(input, variant);
    const existing = await tx.supplierProduct.findUnique({ where: { supplierId_supplierSku: { supplierId: input.supplierId, supplierSku: input.supplierSku } }, select: { id: true, supplierName: true, variantId: true, mappingStatus: true } });
    const data = { supplierName: input.supplierName, variantId: input.variantId, mappingStatus: input.mappingStatus };
    if (!existing) {
      const row = await tx.supplierProduct.create({ data: { supplierId: input.supplierId, supplierSku: input.supplierSku, ...data }, select: { id: true } });
      await appendAudit(tx, actor, { action: "mapping.create", entityType: "SupplierProduct", entityId: row.id, metadata: { supplierId: input.supplierId, supplierSku: input.supplierSku, variantId: input.variantId, mappingStatus: input.mappingStatus } });
      return { id: row.id, created: true };
    }
    const diff = diffFields(existing, data, ["supplierName", "variantId", "mappingStatus"]);
    if (Object.keys(diff).length === 0) return { id: existing.id, created: false };
    await tx.supplierProduct.update({ where: { id: existing.id }, data, select: { id: true } });
    await appendAudit(tx, actor, { action: "mapping.update", entityType: "SupplierProduct", entityId: existing.id, metadata: { supplierId: input.supplierId, supplierSku: input.supplierSku, changes: diff } });
    return { id: existing.id, created: false };
  });
}

/** Changes the product or status of an existing mapping (the supplier and its SKU never change). */
export function updateMapping(client: PrismaClient, actor: AuditActor, id: string, patch: { supplierName?: string | null; variantId?: string | null; mappingStatus?: MappingStatus }) {
  return inTransaction(client, async (tx) => {
    const cur = await tx.supplierProduct.findUnique({ where: { id }, select: { id: true, supplierId: true, supplierSku: true, supplierName: true, variantId: true, mappingStatus: true } });
    if (!cur) throw notFound("The supplier product");
    const next = { supplierName: patch.supplierName === undefined ? cur.supplierName : patch.supplierName, variantId: patch.variantId === undefined ? cur.variantId : patch.variantId, mappingStatus: patch.mappingStatus ?? cur.mappingStatus };
    // Leaving the mapped state un-maps the product: a non-mapped entry may not point at a variant.
    if (next.mappingStatus !== "mapped" && patch.variantId === undefined) next.variantId = null;
    const variant = next.variantId ? await tx.productVariant.findUnique({ where: { id: next.variantId }, select: { origin: true } }) : null;
    if (next.variantId && !variant) throw notFound("The product");
    checkMapping({ supplierId: cur.supplierId, supplierSku: cur.supplierSku, ...next }, variant);
    const diff = diffFields(cur, next, ["supplierName", "variantId", "mappingStatus"]);
    if (Object.keys(diff).length === 0) return { id, changed: false };
    await tx.supplierProduct.update({ where: { id }, data: next, select: { id: true } });
    await appendAudit(tx, actor, { action: "mapping.update", entityType: "SupplierProduct", entityId: id, metadata: { supplierId: cur.supplierId, supplierSku: cur.supplierSku, changes: diff } });
    return { id, changed: true };
  });
}

/** Appends to the supplier's cost history (the old row stays). Supplier cost is never a selling price. */
export function addMappingCost(client: PrismaClient, actor: AuditActor, supplierProductId: string, input: { costCents: number; currency: string }, now: Date) {
  return inTransaction(client, async (tx) => {
    const sp = await tx.supplierProduct.findUnique({ where: { id: supplierProductId }, select: { id: true, supplierId: true, supplierSku: true } });
    if (!sp) throw notFound("The supplier product");
    const row = await tx.supplierCost.create({ data: { supplierProductId, costCents: input.costCents, currency: input.currency, validFrom: now }, select: { id: true } });
    await appendAudit(tx, actor, { action: "cost.add", entityType: "SupplierProduct", entityId: supplierProductId, metadata: { supplierId: sp.supplierId, supplierSku: sp.supplierSku, costCents: input.costCents, currency: input.currency } });
    return { id: row.id };
  });
}

// =============================== pricing overview ===============================

export interface PricingRow {
  id: string;
  name: string;
  variantLabel: string | null;
  sku: string | null;
  publisherName: string;
  status: ProductStatus;
  origin: CatalogueOrigin;
  taxClass: string;
  price: PriceSet | null;
  priceState: PriceState;
  priceValidFrom: Date | null;
  /** Source of the figures: LicenseHub's own price, the publisher's reference price, or neither. */
  priceSource: "licensehub" | "publisher_reference" | "none";
  /** Cheapest current cost across mapped suppliers, in the price's currency when it matches. */
  supplierCost: { costCents: number; currency: string; supplierName: string } | null;
  margin: Margin | null;
}

const pricingSelect = (now: Date) =>
  ({
    ...variantSelect,
    updatedAt: true,
    family: { select: { publisher: { select: { id: true, name: true } }, category: { select: { slug: true } } } },
    prices: { select: { currency: true, referencePriceCents: true, sellingPriceCents: true, listPriceCents: true, priceBasis: true, taxInclusive: true, validFrom: true } },
    supplierProducts: {
      select: {
        supplierId: true, supplierSku: true, variantId: true, mappingStatus: true, supplier: { select: { id: true, name: true, type: true, agreementConfirmed: true, active: true } },
        costs: { select: { costCents: true, currency: true }, where: { validFrom: { lte: now } }, orderBy: { validFrom: "desc" as const }, take: 1 },
      },
    },
  }) satisfies Prisma.ProductVariantSelect;

export async function listPricing(db: Db, f: ProductFilter, page: PageRequest, sort: ProductSort, dir: SortDir, now: Date): Promise<Paged<PricingRow>> {
  const where = productWhere(f);
  const first: Prisma.ProductVariantOrderByWithRelationInput = sort === "updated" ? { updatedAt: dir } : sort === "sku" ? { sku: { sort: dir, nulls: "last" } } : sort === "status" ? { status: dir } : sort === "publisher" ? { family: { publisher: { name: dir } } } : { name: dir };
  const [rows, total] = await Promise.all([
    db.productVariant.findMany({ where, select: pricingSelect(now), orderBy: [first, { id: "asc" }], ...skipTake(page) }),
    db.productVariant.count({ where }),
  ]);
  const items = rows.map((row): PricingRow => {
    const v = toVariant(row, DEFAULT_CURRENCY, new Map());
    const priceRow = row.prices.find((p) => p.currency === DEFAULT_CURRENCY) ?? null;
    const costs = row.supplierProducts.flatMap((sp) => (sp.mappingStatus === "mapped" && sp.costs[0] ? [{ ...sp.costs[0], supplierName: sp.supplier.name }] : []));
    const cheapest = [...costs].sort((a, b) => a.costCents - b.costCents)[0] ?? null;
    return {
      id: row.id, name: row.name, variantLabel: row.variantLabel, sku: row.sku, publisherName: row.family.publisher.name, status: row.status, origin: row.origin, taxClass: row.taxClass,
      price: v.price, priceState: priceState(v.price), priceValidFrom: priceRow?.validFrom ?? null,
      priceSource: v.price?.sellingPriceCents != null && v.price.priceBasis === "licensehub" ? "licensehub" : v.price?.referencePriceCents != null ? "publisher_reference" : "none",
      supplierCost: cheapest, margin: margin(v.price, cheapest ? { costCents: cheapest.costCents, currency: cheapest.currency } : null),
    };
  });
  return paged(items, total, page);
}

// =============================== own stock ===============================

export const OWN_STOCK_SLUG = "licensehub-own-stock";

/**
 * The smallest guided setup for selling keys LicenseHub holds itself: ensure the internal supplier "LicenseHub own stock"
 * exists (type internal), is active and has its agreement attested, then map this commercial product to it. The existing
 * resale rule (a mapped supplier product whose supplier is active with a confirmed agreement) is then satisfied by the
 * existing code; nothing here decides authorisation. `attestation` is the administrator's statement that LicenseHub may
 * resell this product; it is recorded in the audit log under their name. One transaction, so it is all or nothing.
 */
export async function setUpOwnStock(client: PrismaClient, actor: AuditActor, variantId: string, input: { supplierSku: string | null }) {
  return inTransaction(client, async (tx) => {
    const variant = await tx.productVariant.findUnique({ where: { id: variantId }, select: { id: true, slug: true, sku: true, name: true, origin: true } });
    if (!variant) throw notFound("The product");
    if (variant.origin !== "commercial") throw new AdminRuleError("reference_only", "Promote the product to commercial before setting up stock for it.");

    let supplier = await tx.supplier.findUnique({ where: { slug: OWN_STOCK_SLUG }, select: { id: true, type: true, active: true, agreementConfirmed: true } });
    if (!supplier) {
      supplier = await tx.supplier.create({ data: { slug: OWN_STOCK_SLUG, name: "LicenseHub own stock", type: "internal", active: true, agreementConfirmed: true }, select: { id: true, type: true, active: true, agreementConfirmed: true } });
      await appendAudit(tx, actor, { action: "supplier.create", entityType: "Supplier", entityId: supplier.id, metadata: { slug: OWN_STOCK_SLUG, type: "internal" } });
      await appendAudit(tx, actor, { action: "supplier.agreement", entityType: "Supplier", entityId: supplier.id, metadata: { from: false, to: true, attestedBy: actor.adminEmail } });
    } else if (!supplier.active || !supplier.agreementConfirmed) {
      await tx.supplier.update({ where: { id: supplier.id }, data: { active: true, agreementConfirmed: true }, select: { id: true } });
      await appendAudit(tx, actor, { action: "supplier.agreement", entityType: "Supplier", entityId: supplier.id, metadata: { from: supplier.agreementConfirmed, to: true, active: true, attestedBy: actor.adminEmail } });
    }

    const supplierSku = input.supplierSku ?? variant.sku ?? variant.slug;
    const mapping = { supplierId: supplier.id, supplierSku, variantId, mappingStatus: "mapped" as const };
    checkMapping(mapping, { origin: variant.origin });
    const existing = await tx.supplierProduct.findUnique({ where: { supplierId_supplierSku: { supplierId: supplier.id, supplierSku } }, select: { id: true, variantId: true, mappingStatus: true } });
    let supplierProductId: string;
    if (!existing) {
      supplierProductId = (await tx.supplierProduct.create({ data: { supplierId: supplier.id, supplierSku, supplierName: variant.name, variantId, mappingStatus: "mapped" }, select: { id: true } })).id;
      await appendAudit(tx, actor, { action: "mapping.create", entityType: "SupplierProduct", entityId: supplierProductId, metadata: { supplierId: supplier.id, supplierSku, variantId, mappingStatus: "mapped" } });
    } else {
      supplierProductId = existing.id;
      if (existing.variantId !== variantId || existing.mappingStatus !== "mapped") {
        await tx.supplierProduct.update({ where: { id: existing.id }, data: { variantId, mappingStatus: "mapped" }, select: { id: true } });
        await appendAudit(tx, actor, { action: "mapping.update", entityType: "SupplierProduct", entityId: existing.id, metadata: { supplierSku, changes: { variantId: { from: existing.variantId, to: variantId }, mappingStatus: { from: existing.mappingStatus, to: "mapped" } } } });
      }
    }
    await appendAudit(tx, actor, { action: "stock.own", entityType: "ProductVariant", entityId: variantId, metadata: { supplierId: supplier.id, supplierProductId, supplierSku, attestedBy: actor.adminEmail } });
    return { supplierId: supplier.id, supplierProductId, supplierSku };
  });
}

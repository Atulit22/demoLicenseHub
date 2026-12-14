// Product repository: loads what commerce needs to decide whether, and at what price, something can be
// sold, straight from PostgreSQL. Callers never pass a price, SKU, currency or availability in; this is the
// only source of those facts. One query per call (publisher, category, prices and supplier mappings are
// selected in the same round trip), then one grouped query for licence stock: no per-variant queries.

import type { Db } from "../db/prisma";
import { Prisma } from "../db/prisma";
import type { CommerceVariant, PriceSet } from "../commerce/variant";
import { resaleAuthorised } from "../commerce/supplier";
import { STORE_CURRENCY } from "../../lib/currency";

export const DEFAULT_CURRENCY: string = STORE_CURRENCY;

export const variantSelect = {
  id: true,
  catalogueProductId: true,
  familyId: true,
  slug: true,
  sku: true,
  name: true,
  variantLabel: true,
  licenceType: true,
  termMonths: true,
  devices: true,
  devicesUnlimited: true,
  users: true,
  region: true,
  platforms: true,
  taxClass: true,
  status: true,
  origin: true,
  availability: true,
  stockQuantity: true,
  family: { select: { publisher: { select: { name: true } }, category: { select: { slug: true } } } },
  prices: { select: { currency: true, referencePriceCents: true, sellingPriceCents: true, listPriceCents: true, priceBasis: true, taxInclusive: true } },
  supplierProducts: { select: { supplierId: true, supplierSku: true, variantId: true, mappingStatus: true, supplier: { select: { id: true, type: true, agreementConfirmed: true, active: true } } } },
} satisfies Prisma.ProductVariantSelect;

export type VariantRow = Prisma.ProductVariantGetPayload<{ select: typeof variantSelect }>;

/** The commercial view plus the public id the storefront and API use. */
export type CatalogueVariant = CommerceVariant & { catalogueProductId: string };

function toPrice(row: VariantRow, currency: string): PriceSet | null {
  const p = row.prices.find((x) => x.currency === currency);
  if (!p) return null;
  return {
    currency: p.currency,
    referencePriceCents: p.referencePriceCents,
    sellingPriceCents: p.sellingPriceCents,
    listPriceCents: p.listPriceCents,
    priceBasis: p.priceBasis,
    taxInclusive: p.taxInclusive,
  };
}

export function toVariant(row: VariantRow, currency: string, keyStock: Map<string, { total: number; available: number }>): CatalogueVariant {
  const keys = keyStock.get(row.id);
  // A variant sold from licence keys has exactly as much stock as it has available keys; a tracked
  // stock number can only lower that. A variant with no keys at all uses its own stock number (or none).
  const stockQuantity = keys && keys.total > 0 ? (row.stockQuantity === null ? keys.available : Math.min(row.stockQuantity, keys.available)) : row.stockQuantity;
  const supplierProducts = row.supplierProducts.map((sp) => ({ supplierId: sp.supplierId, supplierSku: sp.supplierSku, variantId: sp.variantId, mappingStatus: sp.mappingStatus }));
  const suppliers = row.supplierProducts.map((sp) => sp.supplier);
  return {
    id: row.id,
    catalogueProductId: row.catalogueProductId,
    familyId: row.familyId,
    slug: row.slug,
    sku: row.sku,
    name: row.name,
    variantLabel: row.variantLabel,
    publisherName: row.family.publisher.name,
    categorySlug: row.family.category.slug,
    licenceType: row.licenceType,
    termMonths: row.termMonths,
    devices: row.devicesUnlimited ? null : row.devices,
    users: row.users,
    region: row.region,
    platforms: row.platforms,
    taxClass: row.taxClass,
    status: row.status,
    origin: row.origin,
    availability: row.availability,
    stockQuantity,
    resaleAuthorised: resaleAuthorised(row.id, supplierProducts, suppliers),
    price: toPrice(row, currency),
  };
}

/**
 * Keys per product: how many exist and how many a buyer can take now. A hold that has run out counts as sellable, because the reserve rule
 * (reservations.ts) sells it; counting only `available` made an abandoned order on the last key hide the product for good.
 */
export async function keyStockFor(db: Db, ids: string[], now: Date = new Date()): Promise<Map<string, { total: number; available: number }>> {
  const out = new Map<string, { total: number; available: number }>();
  if (ids.length === 0) return out;
  // One grouped query for every product (the page-level query budget is fixed, not per product).
  const groups = await db.$queryRaw<{ variantId: string; total: number; available: number }[]>(Prisma.sql`
    SELECT "variantId", COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE (status = 'available' OR (status = 'reserved' AND "reservedUntil" <= ${now})) AND ("expiresAt" IS NULL OR "expiresAt" > ${now}))::int AS available
    FROM "LicenceInventory" WHERE "variantId" IN (${Prisma.join(ids)}) GROUP BY "variantId"`);
  for (const g of groups) out.set(g.variantId, { total: g.total, available: g.available });
  return out;
}

const MAX_BATCH = 200;

async function load(db: Db, where: Prisma.ProductVariantWhereInput, currency: string, now: Date): Promise<CatalogueVariant[]> {
  const rows = await db.productVariant.findMany({ where, select: variantSelect, take: MAX_BATCH });
  const stock = await keyStockFor(db, rows.map((r) => r.id), now);
  return rows.map((r) => toVariant(r, currency, stock));
}

/** By internal ids (what carts and orders store). Unknown ids are simply absent from the result. */
export const getVariantsByIds = (db: Db, ids: readonly string[], currency = DEFAULT_CURRENCY, now: Date = new Date()) => (ids.length ? load(db, { id: { in: [...new Set(ids)] } }, currency, now) : Promise.resolve([]));

/** By the storefront's public id (the catalogue product id, e.g. "ms-windows-11-pro"). */
export const getVariantsByPublicIds = (db: Db, publicIds: readonly string[], currency = DEFAULT_CURRENCY, now: Date = new Date()) =>
  publicIds.length ? load(db, { catalogueProductId: { in: [...new Set(publicIds)] } }, currency, now) : Promise.resolve([]);

export async function getVariantByPublicId(db: Db, publicId: string, currency = DEFAULT_CURRENCY, now: Date = new Date()): Promise<CatalogueVariant | null> {
  return (await getVariantsByPublicIds(db, [publicId], currency, now))[0] ?? null;
}

export async function getVariantById(db: Db, id: string, currency = DEFAULT_CURRENCY): Promise<CatalogueVariant | null> {
  return (await getVariantsByIds(db, [id], currency))[0] ?? null;
}

/** Lookup function shape the pure domain functions expect, over an already-loaded batch. */
export const lookupFrom = (variants: readonly CatalogueVariant[]) => {
  const byId = new Map(variants.map((v) => [v.id, v]));
  return (id: string): CatalogueVariant | null => byId.get(id) ?? null;
};

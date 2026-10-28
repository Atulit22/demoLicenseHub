// Supplier repository: suppliers, their SKUs and mappings, cost history and availability history. These are
// administrator operations; no public route calls them (see docs/PERSISTENCE.md, "Admin boundary"). Nothing
// here invents a supplier: the tables are empty until LicenseHub's real suppliers are entered.

import type { Db } from "../db/prisma";
import { costAt, type Margin, margin } from "../commerce/variant";
import { validateMapping, type SupplierType } from "../commerce/supplier";
import { getVariantById } from "./products";

export class SupplierError extends Error {
  readonly code: "invalid_mapping" | "not_found";
  constructor(code: SupplierError["code"], message: string) {
    super(message);
    this.name = "SupplierError";
    this.code = code;
  }
}

export const createSupplier = (db: Db, input: { slug: string; name: string; type: SupplierType }) =>
  db.supplier.create({ data: { slug: input.slug, name: input.name, type: input.type }, select: { id: true, slug: true, agreementConfirmed: true, active: true } });

/** Records that the written resale agreement is on file (or not). Nothing sells through a supplier without it. */
export const setAgreementConfirmed = (db: Db, supplierId: string, confirmed: boolean) => db.supplier.update({ where: { id: supplierId }, data: { agreementConfirmed: confirmed }, select: { id: true, agreementConfirmed: true } });
export const setSupplierActive = (db: Db, supplierId: string, active: boolean) => db.supplier.update({ where: { id: supplierId }, data: { active }, select: { id: true, active: true } });

/** Creates or updates the supplier's own SKU and maps it (or un-maps it) to a variant. */
export async function upsertSupplierProduct(db: Db, input: { supplierId: string; supplierSku: string; supplierName?: string | null; variantId: string | null; mappingStatus: "unmapped" | "mapped" | "rejected" }) {
  const errors = validateMapping({ supplierId: input.supplierId, supplierSku: input.supplierSku, variantId: input.variantId, mappingStatus: input.mappingStatus });
  if (errors.length) throw new SupplierError("invalid_mapping", errors.join("; "));
  const data = { supplierName: input.supplierName ?? null, variantId: input.variantId, mappingStatus: input.mappingStatus };
  return db.supplierProduct.upsert({
    where: { supplierId_supplierSku: { supplierId: input.supplierId, supplierSku: input.supplierSku } },
    create: { supplierId: input.supplierId, supplierSku: input.supplierSku, ...data },
    update: data,
    select: { id: true, supplierSku: true, variantId: true, mappingStatus: true },
  });
}

/** Appends to the cost history; the old row stays, so margin on past orders can be reconstructed. */
export const addSupplierCost = (db: Db, input: { supplierProductId: string; costCents: number; currency: string; validFrom?: Date }) =>
  db.supplierCost.create({ data: { supplierProductId: input.supplierProductId, costCents: input.costCents, currency: input.currency, validFrom: input.validFrom ?? new Date() }, select: { id: true } });

export const recordSupplierAvailability = (db: Db, input: { supplierProductId: string; status: "in_stock" | "low_stock" | "out_of_stock" | "unavailable" | "unknown"; quantity?: number | null; observedAt?: Date }) =>
  db.supplierAvailability.create({ data: { supplierProductId: input.supplierProductId, status: input.status, quantity: input.quantity ?? null, observedAt: input.observedAt ?? new Date() }, select: { id: true } });

export interface SupplierView {
  supplierId: string;
  supplierSku: string;
  active: boolean;
  agreementConfirmed: boolean;
  mappingStatus: "unmapped" | "mapped" | "rejected";
  currentCost: { costCents: number; currency: string } | null;
  latestAvailability: { status: string; quantity: number | null } | null;
}

/** Suppliers mapped to a variant, with the cost in force and the latest reported availability. Bounded: one query. */
export async function getSuppliersForVariant(db: Db, variantId: string, at = new Date()): Promise<SupplierView[]> {
  const rows = await db.supplierProduct.findMany({
    where: { variantId },
    select: {
      supplierId: true,
      supplierSku: true,
      mappingStatus: true,
      supplier: { select: { active: true, agreementConfirmed: true } },
      costs: { select: { costCents: true, currency: true, validFrom: true }, where: { validFrom: { lte: at } }, orderBy: { validFrom: "desc" }, take: 1 },
      availability: { select: { status: true, quantity: true }, orderBy: { observedAt: "desc" }, take: 1 },
    },
    take: 50,
  });
  return rows.map((r) => ({
    supplierId: r.supplierId,
    supplierSku: r.supplierSku,
    active: r.supplier.active,
    agreementConfirmed: r.supplier.agreementConfirmed,
    mappingStatus: r.mappingStatus,
    currentCost: r.costs[0] ? { costCents: r.costs[0].costCents, currency: r.costs[0].currency } : null,
    latestAvailability: r.availability[0] ?? null,
  }));
}

/** Margin for a variant from the cheapest current supplier cost. Null unless price and cost are both known (see `margin`). */
export async function marginForVariant(db: Db, variantId: string, at = new Date()): Promise<Margin | null> {
  const variant = await getVariantById(db, variantId);
  if (!variant) throw new SupplierError("not_found", "variant not found");
  const costs = (await getSuppliersForVariant(db, variantId, at)).flatMap((s) => (s.currentCost && s.mappingStatus === "mapped" ? [{ validFrom: at, ...s.currentCost }] : []));
  const cheapest = [...costs].sort((a, b) => a.costCents - b.costCents)[0] ?? null;
  return margin(variant.price, cheapest ? costAt([cheapest], at) : null);
}

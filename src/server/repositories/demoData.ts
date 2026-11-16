// Database operations for the demonstration environment (seed, mixing check, reset). Only the demo scripts and their tests call this.
// Everything is keyed on the markers in ../demo/demoSafety.ts, so it can only ever touch rows the demo seed itself created.

import { LicenceError } from "../commerce/licence";
import { checkKeyShape } from "../admin/licenceImport";
import { DEMO_CATEGORY_SLUG, DEMO_CUSTOMER_NAME, DEMO_PRODUCT_ID_PREFIX, DEMO_PRODUCTS, DEMO_PUBLISHER_SLUG, DEMO_SOURCE_NAME, DEMO_SUPPLIER_SLUG, demoKey, isSyntheticEmail } from "../demo/demoSafety";
import { inTransaction, type Db, type PrismaClient } from "../db/prisma";
import { stockLicenceKey } from "./licences";

const demoVariantWhere = { catalogueProductId: { startsWith: DEMO_PRODUCT_ID_PREFIX }, sourceName: DEMO_SOURCE_NAME } as const;

/**
 * Reasons this database must NOT receive (or lose) demo data because it holds something that is not demo data. Empty = safe.
 * Real customers (any account whose email is not on a reserved domain), orders or payments of such customers, and licence stock that does
 * not belong to a demo product all mean "this is not a demo database".
 */
export async function findForeignData(db: Db): Promise<string[]> {
  const reasons: string[] = [];
  const customers = await db.customer.findMany({ select: { email: true } });
  const real = customers.filter((c) => !isSyntheticEmail(c.email));
  if (real.length) reasons.push(`${real.length} customer account(s) use a non-reserved email domain`);
  const foreignOrders = await db.order.count({ where: { customer: { email: { not: { in: customers.filter((c) => isSyntheticEmail(c.email)).map((c) => c.email) } } } } });
  if (foreignOrders) reasons.push(`${foreignOrders} order(s) belong to non-demo customers`);
  const foreignStock = await db.licenceInventory.count({ where: { NOT: { variant: demoVariantWhere } } });
  if (foreignStock) reasons.push(`${foreignStock} licence key(s) belong to products that are not demo products`);
  return reasons;
}

export interface DemoSeedInput {
  customerEmail: string;
  /** Hash of the generated customer password; null when the customer already exists (an existing password is never replaced). */
  customerPasswordHash: string | null;
  encryptionKey: Buffer;
  now: Date;
}

/** Idempotent: existing rows are left alone, missing ones are added. Returns what happened, one line each. */
export async function seedDemoCatalogue(db: Db, input: Pick<DemoSeedInput, "encryptionKey">): Promise<string[]> {
  const report: string[] = [];
  const publisher = await db.publisher.upsert({ where: { slug: DEMO_PUBLISHER_SLUG }, create: { slug: DEMO_PUBLISHER_SLUG, name: "Demo Publisher" }, update: {} });
  const category = await db.category.upsert({ where: { slug: DEMO_CATEGORY_SLUG }, create: { slug: DEMO_CATEGORY_SLUG, name: "Demo Software" }, update: {} });
  const supplier = await db.supplier.upsert({
    where: { slug: DEMO_SUPPLIER_SLUG },
    create: { slug: DEMO_SUPPLIER_SLUG, name: "Demo Supplier (demonstration only)", type: "distributor", agreementConfirmed: true },
    update: {},
  });
  let stocked = 0;
  for (const p of DEMO_PRODUCTS) {
    const family = await db.productFamily.upsert({
      where: { catalogueFamilyId: `family-${p.id}` },
      create: { catalogueFamilyId: `family-${p.id}`, publisherId: publisher.id, categoryId: category.id },
      update: {},
    });
    let variant = await db.productVariant.findUnique({ where: { catalogueProductId: p.id }, select: { id: true } });
    if (!variant) {
      variant = await db.productVariant.create({
        data: {
          catalogueProductId: p.id, familyId: family.id, slug: p.id, sku: p.sku, name: p.name, variantLabel: p.label, platforms: [...p.platforms],
          shortDescription: "Demonstration product. Not a real licence.", licenceType: "perpetual", devices: 1, users: 1, region: "EU", taxClass: "standard",
          status: "active", origin: "commercial", availability: "in_stock", sourceName: DEMO_SOURCE_NAME,
        },
        select: { id: true },
      });
      await db.variantPrice.create({ data: { variantId: variant.id, currency: "EUR", sellingPriceCents: p.priceCents, priceBasis: "licensehub" } });
      report.push(`product created: ${p.id} (EUR ${(p.priceCents / 100).toFixed(2)})`);
    } else report.push(`product already exists: ${p.id}`);
    const mapping = await db.supplierProduct.findFirst({ where: { supplierId: supplier.id, variantId: variant.id }, select: { id: true } });
    const supplierProductId =
      mapping?.id ?? (await db.supplierProduct.create({ data: { supplierId: supplier.id, supplierSku: `SUP-${p.sku}`, variantId: variant.id, mappingStatus: "mapped" }, select: { id: true } })).id;
    for (let i = 1; i <= p.keys; i++) {
      const key = demoKey(p.sku, i);
      const problem = checkKeyShape(key);
      if (problem) throw new Error(`synthetic key rejected by the import rules: ${problem}`);
      try {
        await stockLicenceKey(db, { variantId: variant.id, supplierId: supplier.id, supplierProductId, plaintextKey: key, acquisitionCostCents: 1000, currency: "EUR" }, input.encryptionKey);
        stocked++;
      } catch (e) {
        if (!(e instanceof LicenceError && e.code === "duplicate_key")) throw e;
      }
    }
  }
  report.push(`synthetic licence keys added: ${stocked}`);
  return report;
}

/** Creates the verified demo customer unless it exists. Returns true when created. */
export async function ensureDemoCustomer(db: Db, input: Pick<DemoSeedInput, "customerEmail" | "customerPasswordHash" | "now">): Promise<boolean> {
  const existing = await db.customer.findUnique({ where: { email: input.customerEmail }, select: { id: true } });
  if (existing || !input.customerPasswordHash) return false;
  await db.customer.create({
    data: { email: input.customerEmail, name: DEMO_CUSTOMER_NAME, passwordHash: input.customerPasswordHash, passwordChangedAt: input.now, emailVerifiedAt: input.now, countryCode: "DE" },
    select: { id: true },
  });
  return true;
}

export type DemoReset = { ok: true; removed: Record<string, number> } | { ok: false; reason: string };

/**
 * Removes the demo catalogue, its synthetic keys and the demo customer, in one transaction. Refuses (and changes nothing) when:
 *  - the database holds anything that is not demo data (findForeignData), or
 *  - a demo product has been ordered, or a demo key is no longer `available` (a purchase left history that must not be half deleted).
 * In those cases the safe reset is to DROP and re-create the demo database (docs/DEMO.md). The append-only audit log and the administrator
 * accounts are never touched.
 */
export async function resetDemoData(db: PrismaClient, customerEmails: readonly string[]): Promise<DemoReset> {
  const foreign = await findForeignData(db);
  if (foreign.length) return { ok: false, reason: `this database holds non-demo data (${foreign.join("; ")}); nothing was removed` };
  const variants = await db.productVariant.findMany({ where: demoVariantWhere, select: { id: true } });
  const variantIds = variants.map((v) => v.id);
  const ordered = await db.orderItem.count({ where: { variantId: { in: variantIds } } });
  const customerOrders = (await db.order.count({ where: { customer: { email: { in: [...customerEmails] } } } })) + (await db.supportTicket.count({ where: { customer: { email: { in: [...customerEmails] } } } }));
  const used = await db.licenceInventory.count({ where: { variantId: { in: variantIds }, status: { not: "available" } } });
  if (ordered || customerOrders || used) {
    return { ok: false, reason: `demo data has been used (${ordered} order line(s), ${customerOrders} demo-customer order(s)/ticket(s), ${used} key(s) not available); drop and re-create the demo database instead (docs/DEMO.md)` };
  }
  return inTransaction(db, async (tx) => {
    const removed: Record<string, number> = {};
    const customers = await tx.customer.findMany({ where: { email: { in: [...customerEmails] } }, select: { id: true } });
    const customerIds = customers.map((c) => c.id);
    removed.carts = (await tx.cart.deleteMany({ where: { OR: [{ customerId: { in: customerIds } }, { items: { some: { variantId: { in: variantIds } } } }] } })).count;
    removed.keys = (await tx.licenceInventory.deleteMany({ where: { variantId: { in: variantIds } } })).count;
    removed.supplierMappings = (await tx.supplierProduct.deleteMany({ where: { variantId: { in: variantIds } } })).count;
    removed.products = (await tx.productVariant.deleteMany({ where: { id: { in: variantIds } } })).count;
    removed.families = (await tx.productFamily.deleteMany({ where: { catalogueFamilyId: { startsWith: `family-${DEMO_PRODUCT_ID_PREFIX}` }, variants: { none: {} } } })).count;
    removed.suppliers = (await tx.supplier.deleteMany({ where: { slug: DEMO_SUPPLIER_SLUG, products: { none: {} }, inventory: { none: {} } } })).count;
    removed.publishers = (await tx.publisher.deleteMany({ where: { slug: DEMO_PUBLISHER_SLUG, families: { none: {} } } })).count;
    removed.categories = (await tx.category.deleteMany({ where: { slug: DEMO_CATEGORY_SLUG, families: { none: {} } } })).count;
    removed.customers = (await tx.customer.deleteMany({ where: { id: { in: customerIds } } })).count;
    return { ok: true, removed } as const;
  });
}

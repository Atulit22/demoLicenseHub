// Bulk product import, the database half (roadmap section 7). Products are written to the same tables, with the same fixed
// values, as the admin's "New product": a commercial DRAFT with unknown availability, in a new family of its own, so an
// imported product and a hand-made one behave identically afterwards. The commit re-reads the database, ignores the earlier
// preview, and writes the import record, every product, every price and every audit entry in ONE transaction. The unique
// indexes on slug and SKU are the final guard: a clash that appears while the import runs rolls everything back.

import { randomUUID } from "node:crypto";
import type { Db, PrismaClient } from "../db/prisma";
import { inTransaction, isUniqueViolation, Prisma } from "../db/prisma";
import { safeMetadata } from "../admin/audit";
import { paged, skipTake, type PageRequest, type Paged } from "../admin/paging";
import { findDuplicatesInFile, type ImportFormat, type Mapping, type ProductRow, type RowResult } from "../admin/productImport";
import { AdminRuleError } from "../admin/rules";
import { appendAudit, type AuditActor } from "./adminAudit";

export type RowOutcome = "ready" | "invalid" | "duplicate_in_file" | "already_exists";

export interface ClassifiedRow {
  line: number;
  label: string;
  outcome: RowOutcome;
  /** What is wrong, one sentence each. Empty for a ready row. */
  errors: string[];
  /** For a ready row: what will be created, for the preview. */
  preview?: { name: string; slug: string; publisher: string; category: string; subcategory: string | null; sku: string | null; price: string | null };
}

export interface ResolvedRow extends ProductRow {
  publisherId: string;
  categoryId: string;
  subcategoryId: string | null;
}

export interface ImportPlan {
  rows: ClassifiedRow[];
  accepted: ResolvedRow[];
  counts: { rows: number; ready: number; invalid: number; duplicateInFile: number; alreadyExists: number; priced: number };
}

interface Ref {
  id: string;
  slug: string;
  name: string;
}

/** Slug first (exact), then exact name ignoring case. A name shared by two records is ambiguous and refused. */
function resolveRef(value: string, all: Ref[], what: string): { id: string } | { error: string } {
  const v = value.toLowerCase();
  const bySlug = all.find((r) => r.slug === v);
  if (bySlug) return { id: bySlug.id };
  const byName = all.filter((r) => r.name.toLowerCase() === v);
  if (byName.length === 1) return { id: byName[0].id };
  if (byName.length > 1) return { error: `Several ${what}s are called "${value}": use the slug.` };
  return { error: `There is no ${what} "${value}". Create it first, or use an existing slug or exact name.` };
}

const priceText = (r: ProductRow): string | null => (r.price ? `${r.price.sellingPriceCents === null ? "no selling price" : (r.price.sellingPriceCents / 100).toFixed(2)} ${r.price.currency}` : null);

/** Classifies every parsed row against the catalogue as it is now. Reads only. */
export async function planProductImport(db: Db, results: RowResult[]): Promise<ImportPlan> {
  const [publishers, categories, subcategories] = await Promise.all([
    db.publisher.findMany({ select: { id: true, slug: true, name: true }, take: 2000 }),
    db.category.findMany({ select: { id: true, slug: true, name: true }, take: 500 }),
    db.subcategory.findMany({ select: { id: true, slug: true, name: true, categoryId: true }, take: 3000 }),
  ]);
  const good = results.filter((r) => r.row).map((r) => r.row!);
  const slugs = [...new Set(good.map((r) => r.slug))];
  const skus = [...new Set(good.flatMap((r) => (r.sku ? [r.sku.toLowerCase()] : [])))];
  const [slugRows, aliasRows, skuRows] = await Promise.all([
    slugs.length ? db.productVariant.findMany({ where: { slug: { in: slugs } }, select: { slug: true } }) : [],
    slugs.length ? db.productSlugAlias.findMany({ where: { slug: { in: slugs } }, select: { slug: true } }) : [],
    skus.length ? db.$queryRaw<{ sku: string }[]>`SELECT lower(sku) AS sku FROM "ProductVariant" WHERE lower(sku) = ANY(${skus}::text[])` : [],
  ]);
  const takenSlug = new Set([...slugRows.map((r) => r.slug), ...aliasRows.map((r) => r.slug)]);
  const takenSku = new Set(skuRows.map((r) => r.sku));
  const dups = findDuplicatesInFile(results);

  const rows: ClassifiedRow[] = [];
  const accepted: ResolvedRow[] = [];
  for (const r of results) {
    if (!r.row) { rows.push({ line: r.line, label: r.label, outcome: "invalid", errors: r.errors }); continue; }
    const row = r.row;
    const dup = dups.get(r.line);
    if (dup) { rows.push({ line: r.line, label: r.label, outcome: "duplicate_in_file", errors: [dup] }); continue; }
    const errors: string[] = [];
    const pub = resolveRef(row.publisher, publishers, "publisher");
    const cat = resolveRef(row.category, categories, "category");
    if ("error" in pub) errors.push(pub.error);
    if ("error" in cat) errors.push(cat.error);
    let subcategoryId: string | null = null;
    if (row.subcategory && !("error" in cat)) {
      const own = subcategories.filter((s) => s.categoryId === cat.id);
      const sub = resolveRef(row.subcategory, own, "subcategory of that category");
      if ("error" in sub) errors.push(sub.error);
      else subcategoryId = sub.id;
    }
    if (errors.length) { rows.push({ line: r.line, label: r.label, outcome: "invalid", errors }); continue; }
    const clash: string[] = [];
    if (takenSlug.has(row.slug)) clash.push(`A product (or a former address of one) already uses the slug "${row.slug}".`);
    if (row.sku && takenSku.has(row.sku.toLowerCase())) clash.push(`A product already uses the SKU "${row.sku}".`);
    if (clash.length) { rows.push({ line: r.line, label: r.label, outcome: "already_exists", errors: clash }); continue; }
    rows.push({ line: r.line, label: r.label, outcome: "ready", errors: [], preview: { name: row.name, slug: row.slug, publisher: row.publisher, category: row.category, subcategory: row.subcategory, sku: row.sku, price: priceText(row) } });
    accepted.push({ ...row, publisherId: (pub as { id: string }).id, categoryId: (cat as { id: string }).id, subcategoryId });
  }
  const n = (o: RowOutcome) => rows.filter((x) => x.outcome === o).length;
  return { rows, accepted, counts: { rows: results.length, ready: accepted.length, invalid: n("invalid"), duplicateInFile: n("duplicate_in_file"), alreadyExists: n("already_exists"), priced: accepted.filter((a) => a.price).length } };
}

export interface ImportOutcome {
  importId: string;
  rowCount: number;
  created: number;
  rejected: number;
}

/** The fixed facts of a new product, identical to the admin's "New product" (adminCatalogue.createProduct). */
const SOURCE_NAME = "LicenseHub administration";

export async function commitProductImport(
  client: PrismaClient,
  actor: AuditActor,
  plan: ImportPlan,
  opts: { acceptSkipped: boolean; format: ImportFormat; sourceName: string | null; mapping: Mapping; now: Date },
): Promise<ImportOutcome> {
  const skipped = plan.counts.rows - plan.counts.ready;
  if (skipped > 0 && !opts.acceptSkipped) throw new AdminRuleError("conflict", `${skipped} of ${plan.counts.rows} rows cannot be imported. Fix them, or confirm that they may be skipped.`);
  if (plan.accepted.length === 0) throw new AdminRuleError("conflict", "There is nothing to import.");
  const rows = plan.accepted;
  try {
    return await inTransaction(client, async (tx) => {
      // The catalogue may have changed since the plan was made: former addresses are not covered by a unique index on the product table.
      const aliases = await tx.productSlugAlias.findMany({ where: { slug: { in: rows.map((r) => r.slug) } }, select: { slug: true }, take: 1 });
      if (aliases.length) throw new AdminRuleError("conflict", `The slug "${aliases[0].slug}" became a former address of another product while the import ran. Nothing was imported.`);

      const imp = await tx.productImport.create({
        data: { importedById: actor.adminId, importedByEmail: actor.adminEmail, sourceName: opts.sourceName, format: opts.format, rowCount: plan.counts.rows, createdCount: rows.length, rejectedCount: skipped, mapping: opts.mapping as Prisma.InputJsonObject },
        select: { id: true },
      });
      const ids = rows.map(() => ({ family: randomUUID(), variant: randomUUID(), seed: randomUUID() }));
      await tx.productFamily.createMany({
        data: rows.map((r, i) => ({ id: ids[i].family, catalogueFamilyId: `admin-${ids[i].seed}`, publisherId: r.publisherId, categoryId: r.categoryId, subcategoryId: r.subcategoryId })),
      });
      await tx.productVariant.createMany({
        data: rows.map((r, i) => ({
          id: ids[i].variant,
          catalogueProductId: `admin-${ids[i].seed}`,
          familyId: ids[i].family,
          importId: imp.id,
          slug: r.slug,
          sku: r.sku,
          name: r.name,
          variantLabel: r.variantLabel,
          shortDescription: r.shortDescription,
          description: r.description,
          platforms: r.platforms,
          licenceType: r.licenceType,
          termMonths: r.termMonths,
          region: r.region,
          status: "draft" as const,
          origin: "commercial" as const,
          availability: "unknown" as const,
          sourceName: SOURCE_NAME,
          // A reference to where an image lives, never shown: the storefront renders only an authorised, hosted copy.
          ...(r.image ? { images: [{ url: r.image.url, localPath: null, alt: r.image.alt, role: "primary", rights: "unverified", rightsRef: null }] as Prisma.InputJsonArray } : {}),
        })),
      });
      const priced = rows.flatMap((r, i) => (r.price ? [{ r, variantId: ids[i].variant }] : []));
      if (priced.length) {
        await tx.variantPrice.createMany({
          data: priced.map(({ r, variantId }) => ({
            variantId,
            currency: r.price!.currency,
            referencePriceCents: null,
            sellingPriceCents: r.price!.sellingPriceCents,
            listPriceCents: r.price!.listPriceCents,
            taxInclusive: r.price!.taxInclusive,
            priceBasis: r.price!.sellingPriceCents === null ? null : ("licensehub" as const),
            validFrom: opts.now,
          })),
        });
      }
      const audit = (action: string, entityType: string, entityId: string | null, metadata: Record<string, unknown>) => ({
        adminId: actor.adminId, adminEmail: actor.adminEmail, action, entityType, entityId, correlationId: actor.correlationId, metadata: safeMetadata(metadata) as Prisma.InputJsonObject,
      });
      await tx.adminAuditLog.createMany({
        data: [
          ...rows.map((r, i) => audit("product.create", "ProductVariant", ids[i].variant, { slug: r.slug, name: r.name, publisherId: r.publisherId, categoryId: r.categoryId, importId: imp.id })),
          ...priced.map(({ r, variantId }) => audit("price.set", "ProductVariant", variantId, { currency: r.price!.currency, created: true, importId: imp.id })),
        ],
      });
      await appendAudit(tx, actor, {
        action: "product.import", entityType: "ProductImport", entityId: imp.id,
        metadata: { format: opts.format, sourceName: opts.sourceName, rowCount: plan.counts.rows, created: rows.length, rejected: skipped, priced: priced.length, mapping: opts.mapping },
      });
      return { importId: imp.id, rowCount: plan.counts.rows, created: rows.length, rejected: skipped };
    });
  } catch (e) {
    if (isUniqueViolation(e, "slug") || isUniqueViolation(e, "sku")) throw new AdminRuleError("conflict", "Another change used one of these slugs or SKUs while the import ran. Nothing was imported. Check the file again.");
    throw e;
  }
}

// =============================== history ===============================

export interface ImportRow {
  id: string;
  createdAt: Date;
  importedByEmail: string;
  sourceName: string | null;
  format: string;
  rowCount: number;
  createdCount: number;
  rejectedCount: number;
  status: "completed" | "rolled_back";
}

const importSelect = { id: true, createdAt: true, importedByEmail: true, sourceName: true, format: true, rowCount: true, createdCount: true, rejectedCount: true, status: true } as const;

export async function listProductImports(db: Db, page: PageRequest): Promise<Paged<ImportRow>> {
  const [rows, total] = await Promise.all([db.productImport.findMany({ orderBy: [{ createdAt: "desc" }, { id: "desc" }], ...skipTake(page), select: importSelect }), db.productImport.count()]);
  return paged(rows, total, page);
}

export interface ImportDetail extends ImportRow {
  mapping: Record<string, string>;
  rolledBackAt: Date | null;
  rolledBackByEmail: string | null;
  rollbackReason: string | null;
  /** Products that still exist from this import (a rolled-back import has none). Bounded. */
  products: { id: string; name: string; slug: string; sku: string | null; status: string; publisher: string; category: string }[];
  productCount: number;
}

export async function getProductImportDetail(db: Db, id: string): Promise<ImportDetail | null> {
  const imp = await db.productImport.findUnique({ where: { id }, select: { ...importSelect, mapping: true, rolledBackAt: true, rolledBackByEmail: true, rollbackReason: true } });
  if (!imp) return null;
  const [products, productCount] = await Promise.all([
    db.productVariant.findMany({ where: { importId: id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 100, select: { id: true, name: true, slug: true, sku: true, status: true, family: { select: { publisher: { select: { name: true } }, category: { select: { name: true } } } } } }),
    db.productVariant.count({ where: { importId: id } }),
  ]);
  return { ...imp, mapping: imp.mapping as Record<string, string>, productCount, products: products.map((p) => ({ id: p.id, name: p.name, slug: p.slug, sku: p.sku, status: p.status, publisher: p.family.publisher.name, category: p.family.category.name })) };
}

// =============================== rollback ===============================

/**
 * Undoes an import by deleting the products it created, but only while every one of them is still an untouched draft:
 * nothing else may depend on a product (cart line, order line, licence key, supplier mapping, relation). Otherwise nothing
 * is deleted and the blockers are named. The import record stays, marked rolled back with who, when and why.
 */
export function rollbackProductImport(client: PrismaClient, actor: AuditActor, id: string, reason: string, now: Date) {
  return inTransaction(client, async (tx) => {
    const imp = await tx.productImport.findUnique({ where: { id }, select: { id: true, status: true } });
    if (!imp) throw new AdminRuleError("not_found", "The import was not found.");
    if (imp.status !== "completed") throw new AdminRuleError("conflict", "This import has already been rolled back.");
    const variants = await tx.productVariant.findMany({
      where: { importId: id },
      select: { id: true, slug: true, status: true, familyId: true, _count: { select: { cartItems: true, orderItems: true, licenceInventory: true, supplierProducts: true, relationsFrom: true, relationsTo: true } } },
    });
    const blockers: string[] = [];
    const notDraft = variants.filter((v) => v.status !== "draft").length;
    if (notDraft) blockers.push(`${notDraft} product${notDraft === 1 ? " is" : "s are"} no longer a draft`);
    const sum = (k: keyof (typeof variants)[number]["_count"]) => variants.reduce((n, v) => n + v._count[k], 0);
    for (const [k, text] of [["cartItems", "in a cart"], ["orderItems", "on an order"], ["licenceInventory", "holding licence keys"], ["supplierProducts", "mapped to a supplier"], ["relationsFrom", "related to another product"], ["relationsTo", "related to another product"]] as const) {
      const c = sum(k);
      if (c) blockers.push(`${c} ${text}`);
    }
    if (blockers.length) throw new AdminRuleError("in_use", `This import cannot be rolled back because ${blockers.join(", ")}. Archive those products instead.`);

    const done = await tx.productImport.updateMany({ where: { id, status: "completed" }, data: { status: "rolled_back", rolledBackAt: now, rolledBackById: actor.adminId, rolledBackByEmail: actor.adminEmail, rollbackReason: reason } });
    if (done.count !== 1) throw new AdminRuleError("conflict", "This import has already been rolled back.");
    await tx.productVariant.deleteMany({ where: { id: { in: variants.map((v) => v.id) } } }); // prices and former addresses go with them (cascade)
    const familyIds = [...new Set(variants.map((v) => v.familyId))];
    const stillUsed = await tx.productVariant.findMany({ where: { familyId: { in: familyIds } }, select: { familyId: true }, distinct: ["familyId"] });
    const keep = new Set(stillUsed.map((s) => s.familyId));
    await tx.productFamily.deleteMany({ where: { id: { in: familyIds.filter((f) => !keep.has(f)) } } });
    await appendAudit(tx, actor, { action: "product.import.rollback", entityType: "ProductImport", entityId: id, metadata: { reason, deleted: variants.length, slugs: variants.slice(0, 20).map((v) => v.slug) } });
    return { id, status: "rolled_back" as const, deleted: variants.length };
  });
}

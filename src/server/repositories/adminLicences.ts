// Licence key import persistence. A key is encrypted and fingerprinted the moment it is read; the plaintext is never
// stored, logged, audited or returned (previews carry a mask of the last four characters only).
//
// Preview and commit run the same classification, and commit re-runs it against the database as it is at that
// moment: the client's earlier preview is never trusted. The accepted rows are inserted in ONE transaction together
// with the audit record, so an import either lands completely (with the skipped rows reported) or not at all.
// The unique fingerprint is the final guard against a duplicate: a key stocked by a concurrent import is counted as a
// duplicate, never inserted twice.

import type { PrismaClient } from "../db/prisma";
import { inTransaction } from "../db/prisma";
import { fingerprintSecret, encryptSecret } from "../commerce/security";
import { maskKey, type ParsedRow, type RowIssue } from "../admin/licenceImport";
import { AdminRuleError, checkLicenceDisable } from "../admin/rules";
import { appendAudit, type AuditActor } from "./adminAudit";

export type RowOutcome = "ready" | "duplicate_in_file" | "already_stocked" | "invalid";

export interface ClassifiedRow {
  line: number;
  product: string;
  /** Resolved product name, when the reference matched exactly one product. */
  productName: string | null;
  maskedKey: string;
  region: string | null;
  /** The supplier-confirmed expiry the file gave this key (ISO UTC), or null. */
  expiresAt: string | null;
  outcome: RowOutcome;
  reason: string | null;
}

export interface ImportPlan {
  rows: ClassifiedRow[];
  /** What will be inserted. Keys are encrypted already; nothing here is readable. */
  accepted: { line: number; variantId: string; supplierId: string; supplierProductId: string; keyCiphertext: string; keyFingerprint: string; region: string | null; expiresAt: Date | null; expiryRef: string | null }[];
  counts: { processed: number; ready: number; duplicateInFile: number; alreadyStocked: number; invalid: number };
}

interface VariantRef {
  id: string;
  sku: string | null;
  slug: string;
  name: string;
  variantLabel: string | null;
  region: string | null;
  origin: "reference" | "commercial";
}

/** Matches a product reference by SKU, then slug, then exact name. A name shared by several products is ambiguous and refused. */
function resolve(ref: string, variants: VariantRef[]): { variant: VariantRef } | { error: string } {
  const r = ref.trim().toLowerCase();
  const bySku = variants.find((v) => v.sku?.toLowerCase() === r);
  if (bySku) return { variant: bySku };
  const bySlug = variants.find((v) => v.slug === r);
  if (bySlug) return { variant: bySlug };
  const byName = variants.filter((v) => v.name.toLowerCase() === r);
  if (byName.length === 1) return { variant: byName[0] };
  if (byName.length > 1) return { error: "several products have this name: use the SKU or slug" };
  return { error: "no product has this SKU, slug or name" };
}

const chunks = <T>(items: T[], size: number): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

/**
 * `defaultExpiryRef` is the batch's purchase reference: a row that gives an expiry but no reference of its own is confirmed by it. A row with an
 * expiry and no reference at all is refused (an expiry is only recorded when the supplier's confirmation can be named), and so is an expiry
 * that has already passed (such a key could never be sold).
 */
export async function planImport(db: PrismaClient, parsed: { rows: ParsedRow[]; issues: RowIssue[] }, encryptionKey: Buffer, opts: { defaultExpiryRef?: string; now?: Date } = {}): Promise<ImportPlan> {
  const now = opts.now ?? new Date();
  const refs = [...new Set(parsed.rows.map((r) => r.product.trim()))];
  const lower = refs.map((r) => r.toLowerCase());
  const variants = refs.length
    ? await db.productVariant.findMany({
        where: { OR: [{ sku: { in: refs, mode: "insensitive" } }, { slug: { in: lower } }, { name: { in: refs, mode: "insensitive" } }] },
        select: { id: true, sku: true, slug: true, name: true, variantLabel: true, region: true, origin: true },
        take: 5000,
      })
    : [];

  // Every key must record where it came from: a mapped supply source (an active supplier with a confirmed agreement) for its
  // product. The internal "LicenseHub own stock" supplier is one such source. A product without one cannot be stocked.
  const sources = variants.length
    ? await db.supplierProduct.findMany({
        where: { variantId: { in: variants.map((v) => v.id) }, mappingStatus: "mapped", supplier: { active: true, agreementConfirmed: true } },
        select: { id: true, supplierId: true, variantId: true, supplier: { select: { type: true } } },
        orderBy: { createdAt: "asc" },
      })
    : [];
  const sourceOf = (variantId: string) => {
    const mine = sources.filter((s) => s.variantId === variantId);
    return mine.find((s) => s.supplier.type === "internal") ?? mine[0] ?? null;
  };

  const fingerprints = parsed.rows.map((r) => fingerprintSecret(r.key, encryptionKey));
  const stocked = new Set<string>();
  for (const part of chunks([...new Set(fingerprints)], 1000)) {
    for (const row of await db.licenceInventory.findMany({ where: { keyFingerprint: { in: part } }, select: { keyFingerprint: true } })) stocked.add(row.keyFingerprint);
  }

  const seen = new Set<string>();
  const rows: ClassifiedRow[] = parsed.issues.map((i) => ({ line: i.line, product: "", productName: null, maskedKey: "", region: null, outcome: "invalid", reason: i.reason, expiresAt: null }));
  const accepted: ImportPlan["accepted"] = [];

  parsed.rows.forEach((row, i) => {
    const base = { line: row.line, product: row.product, maskedKey: maskKey(row.key), region: row.region, expiresAt: row.expiresAt?.toISOString() ?? null };
    const expiryRef = row.expiresAt ? (row.expiryRef ?? opts.defaultExpiryRef?.trim() ?? "") : "";
    if (row.expiresAt && row.expiresAt <= now) return void rows.push({ ...base, productName: null, outcome: "invalid", reason: "the expiry has already passed: a key that has expired cannot be stocked" });
    if (row.expiresAt && expiryRef === "") return void rows.push({ ...base, productName: null, outcome: "invalid", reason: "an expiry needs the supplier's confirmation reference: add an expiry_ref column or fill in the purchase reference" });
    const found = resolve(row.product, variants);
    if ("error" in found) return void rows.push({ ...base, productName: null, outcome: "invalid", reason: found.error });
    const v = found.variant;
    const named = { ...base, productName: v.variantLabel ? `${v.name} (${v.variantLabel})` : v.name };
    if (v.origin !== "commercial") return void rows.push({ ...named, outcome: "invalid", reason: "this is a reference product: it is publisher information and cannot hold stock" });
    if (row.region && v.region && row.region !== v.region) return void rows.push({ ...named, outcome: "invalid", reason: `the product is sold for region ${v.region}, not ${row.region}` });
    const source = sourceOf(v.id);
    if (!source) return void rows.push({ ...named, outcome: "invalid", reason: "this product has no authorised supply source: set up own stock (or map an active supplier) first" });
    const fp = fingerprints[i];
    if (seen.has(fp)) return void rows.push({ ...named, outcome: "duplicate_in_file", reason: "this key appears earlier in the file" });
    seen.add(fp);
    if (stocked.has(fp)) return void rows.push({ ...named, outcome: "already_stocked", reason: "this key is already in the inventory" });
    rows.push({ ...named, outcome: "ready", reason: null });
    accepted.push({ line: row.line, variantId: v.id, supplierId: source.supplierId, supplierProductId: source.id, keyCiphertext: encryptSecret(row.key, encryptionKey), keyFingerprint: fp, region: row.region, expiresAt: row.expiresAt, expiryRef: row.expiresAt ? expiryRef : null });
  });

  rows.sort((a, b) => a.line - b.line);
  const n = (o: RowOutcome) => rows.filter((r) => r.outcome === o).length;
  return {
    rows,
    accepted,
    counts: { processed: parsed.rows.length + parsed.issues.length, ready: accepted.length, duplicateInFile: n("duplicate_in_file"), alreadyStocked: n("already_stocked"), invalid: n("invalid") },
  };
}

export interface ImportResult {
  processed: number;
  imported: number;
  duplicates: number;
  invalid: number;
  /** The batch record that ties these keys to who imported them, when, and what they cost. */
  batchId: string;
}

/** Provenance supplied with a commit. Everything is optional; the importer and the time are always recorded. */
export interface BatchInput {
  purchaseReference?: string;
  acquisitionCostCents?: number;
  currency?: string;
  sourceName?: string;
}

/**
 * Inserts the accepted rows and the audit record in one transaction. When rows were skipped the caller must have
 * said so (`acceptSkipped`): an import never silently drops anything. Keys that a concurrent import stocked between
 * planning and insert are skipped by the unique fingerprint and reported as duplicates.
 */
export async function commitImport(client: PrismaClient, actor: AuditActor, plan: ImportPlan, opts: { acceptSkipped: boolean; batch?: BatchInput }): Promise<ImportResult> {
  const skipped = plan.counts.processed - plan.counts.ready;
  if (skipped > 0 && !opts.acceptSkipped) throw new AdminRuleError("conflict", `${skipped} of ${plan.counts.processed} rows cannot be imported. Fix them, or confirm that they may be skipped.`);
  if (plan.accepted.length === 0) throw new AdminRuleError("conflict", "There is nothing to import.");
  const batch = opts.batch ?? {};
  const cost = batch.acquisitionCostCents !== undefined && batch.currency ? { acquisitionCostCents: batch.acquisitionCostCents, currency: batch.currency } : { acquisitionCostCents: null, currency: null };
  return inTransaction(client, async (tx) => {
    const created_ = await tx.licenceBatch.create({
      data: { importedById: actor.adminId, importedByEmail: actor.adminEmail, purchaseReference: batch.purchaseReference ?? null, sourceName: batch.sourceName ?? null, ...cost, keyCount: plan.accepted.length },
      select: { id: true },
    });
    const created = await tx.licenceInventory.createMany({
      data: plan.accepted.map((a) => ({ variantId: a.variantId, supplierId: a.supplierId, supplierProductId: a.supplierProductId, keyCiphertext: a.keyCiphertext, keyFingerprint: a.keyFingerprint, batchId: created_.id, ...cost, expiresAt: a.expiresAt, expiryRef: a.expiryRef, metadata: { source: "admin-import", ...(a.region ? { region: a.region } : {}) } })),
      skipDuplicates: true,
    });
    // Another import stocked every one of these keys between planning and now: nothing to record, so nothing is kept.
    if (created.count === 0) throw new AdminRuleError("conflict", "Every key in this file was stocked by another import in the meantime. Nothing was imported.");
    const perProduct = new Map<string, number>();
    for (const a of plan.accepted) perProduct.set(a.variantId, (perProduct.get(a.variantId) ?? 0) + 1);
    const result: ImportResult = {
      processed: plan.counts.processed,
      imported: created.count,
      duplicates: plan.counts.duplicateInFile + plan.counts.alreadyStocked + (plan.accepted.length - created.count),
      invalid: plan.counts.invalid,
      batchId: created_.id,
    };
    // The batch records what the file held as well as what landed, so a restock can be reconciled against the supplier's file.
    await tx.licenceBatch.update({ where: { id: created_.id }, data: { keyCount: created.count, rowsTotal: result.processed, rowsDuplicate: result.duplicates, rowsInvalid: result.invalid }, select: { id: true } });
    // Counts, product ids and the provenance the administrator typed: never a key, a ciphertext or a fingerprint.
    await appendAudit(tx, actor, {
      action: "licence.import", entityType: "LicenceBatch", entityId: created_.id,
      metadata: { ...result, products: Object.fromEntries(perProduct), purchaseReference: batch.purchaseReference ?? null, acquisitionCostCents: cost.acquisitionCostCents, currency: cost.currency, sourceName: batch.sourceName ?? null },
    });
    return result;
  });
}

// =============================== disable one key ===============================

/**
 * Marks one `available` key `invalid` so no order can ever select it, and records who, when, why and the before/after state.
 * The row is updated only if it is still in the state the rule was checked against, so a reservation that wins a race is
 * never overwritten. The audit record carries the key's id and product, never the key, ciphertext or fingerprint.
 */
export function disableLicence(client: PrismaClient, actor: AuditActor, id: string, reason: string) {
  return inTransaction(client, async (tx) => {
    const cur = await tx.licenceInventory.findUnique({ where: { id }, select: { id: true, status: true, variantId: true } });
    if (!cur) throw new AdminRuleError("not_found", "The licence key was not found.");
    checkLicenceDisable(cur.status);
    const done = await tx.licenceInventory.updateMany({ where: { id, status: cur.status }, data: { status: "invalid", reservedUntil: null } });
    if (done.count !== 1) throw new AdminRuleError("conflict", "The key changed while you were disabling it. Reload and check its state.");
    await appendAudit(tx, actor, { action: "licence.disable", entityType: "LicenceInventory", entityId: id, metadata: { from: cur.status, to: "invalid", reason, variantId: cur.variantId } });
    return { id, status: "invalid" as const };
  });
}

// =============================== supplier-confirmed expiry ===============================

/**
 * Records, corrects or clears the supplier-confirmed expiry of one key (rule D-10). Allowed in every key state, because the supplier may confirm or
 * correct a date for a key already sold; it changes only the date and its reference, never the key, its status or its owner. Nothing ever extends an
 * expiry by itself: only this call (an administrator, with the supplier's reference and a reason) does. The audit row holds the before and after
 * values, never the key, ciphertext or fingerprint.
 */
export function setLicenceExpiry(client: PrismaClient, actor: AuditActor, id: string, input: { expiresAt: Date | null; ref: string | null; reason: string }) {
  return inTransaction(client, async (tx) => {
    const cur = await tx.licenceInventory.findUnique({ where: { id }, select: { id: true, variantId: true, expiresAt: true, expiryRef: true } });
    if (!cur) throw new AdminRuleError("not_found", "The licence key was not found.");
    const done = await tx.licenceInventory.updateMany({ where: { id, expiresAt: cur.expiresAt, expiryRef: cur.expiryRef }, data: { expiresAt: input.expiresAt, expiryRef: input.expiresAt ? input.ref : null } });
    if (done.count !== 1) throw new AdminRuleError("conflict", "The expiry of this key changed while you were editing it. Reload and check it.");
    await appendAudit(tx, actor, {
      action: input.expiresAt ? "licence.expiry.set" : "licence.expiry.clear", entityType: "LicenceInventory", entityId: id,
      metadata: { variantId: cur.variantId, from: { expiresAt: cur.expiresAt?.toISOString() ?? null, ref: cur.expiryRef }, to: { expiresAt: input.expiresAt?.toISOString() ?? null, ref: input.expiresAt ? input.ref : null }, reason: input.reason },
    });
    return { id, expiresAt: input.expiresAt?.toISOString() ?? null, expiryRef: input.expiresAt ? input.ref : null };
  });
}

// =============================== withdraw a whole batch ===============================

export interface BatchWithdrawal {
  id: string;
  /** Keys moved from available to invalid by THIS request. */
  withdrawn: number;
  /** Held for an order in progress: left alone. Run the withdrawal again once those orders are paid or lapse. */
  reserved: number;
  /** Already with a customer (assigned or delivered): left alone. They need the licence report / replacement / refund workflows. */
  sold: number;
  /** Already invalid or revoked before this request. */
  unusable: number;
}

/**
 * Takes every UNSOLD key of one import batch out of circulation (available -> invalid), for a batch found to be bad after it was imported
 * (a supplier recall, leaked or wrong keys). The same rule as disabling one key (checkLicenceDisable): only `available` keys move. Reserved
 * keys belong to an order in progress and sold keys to a customer; they are counted and reported, never touched.
 *
 * One transaction: the batch's available keys are locked (FOR UPDATE, so a checkout cannot reserve one half-way through), moved only if still
 * available, and one `licence.batch.withdraw` audit row records the counts, per product, and the reason. It never reads or returns a key.
 * Repeating it is harmless: a second run withdraws 0 (and is audited, so the attempt is visible). Stock figures follow at once, because
 * availability is computed from the keys (repositories/products.ts).
 */
export function withdrawBatch(client: PrismaClient, actor: AuditActor, batchId: string, reason: string): Promise<BatchWithdrawal> {
  return inTransaction(client, async (tx) => {
    const batch = await tx.licenceBatch.findUnique({ where: { id: batchId }, select: { id: true } });
    if (!batch) throw new AdminRuleError("not_found", "The import batch was not found.");
    const locked = await tx.$queryRaw<{ id: string; variantId: string }[]>`
      SELECT id, "variantId" FROM "LicenceInventory" WHERE "batchId" = ${batchId} AND status = 'available' ORDER BY id FOR UPDATE`;
    const ids = locked.map((r) => r.id);
    const moved = ids.length ? (await tx.licenceInventory.updateMany({ where: { id: { in: ids }, status: "available" }, data: { status: "invalid", reservedUntil: null } })).count : 0;
    if (moved !== ids.length) throw new AdminRuleError("conflict", "Keys of this batch changed while they were being withdrawn. Reload and try again.");
    const counts = await tx.licenceInventory.groupBy({ by: ["status"], where: { batchId }, _count: { _all: true } });
    const n = (...s: string[]) => counts.filter((c) => s.includes(c.status)).reduce((sum, c) => sum + c._count._all, 0);
    const perVariant: Record<string, number> = {};
    for (const r of locked) perVariant[r.variantId] = (perVariant[r.variantId] ?? 0) + 1;
    const result: BatchWithdrawal = { id: batchId, withdrawn: moved, reserved: n("reserved"), sold: n("assigned", "delivered"), unusable: n("invalid", "revoked") - moved };
    await appendAudit(tx, actor, { action: "licence.batch.withdraw", entityType: "LicenceBatch", entityId: batchId, metadata: { ...result, byVariant: perVariant, reason } });
    return result;
  });
}

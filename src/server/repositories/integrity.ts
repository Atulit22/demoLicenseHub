// "Can the database be in an impossible state?" as SQL. Each check returns the ids of the offending rows; an empty result for every check
// means the licence inventory, the orders and the refund ledger agree. Read-only: nothing here writes.
//
// Used in two places: after every step of the lifecycle tests (src/server/testing/invariants.ts) and by the `checkIntegrity` job in
// production (src/server/jobs/checkIntegrity.ts), which raises an exception for a person when one fails. Each check is ONE statement, so
// it sees one consistent snapshot even while orders are being processed.

import type { Db } from "../db/prisma";

type Rows = Promise<{ id: string }[]>;

export interface IntegrityCheck {
  /** Stable machine name (dedupe keys, logs). */
  key: string;
  /** What it means in words (exception text, test failures). */
  name: string;
  run: (db: Db) => Rows;
}

export const INTEGRITY_CHECKS: readonly IntegrityCheck[] = [
  {
    key: "sold_without_assignment",
    name: "a sold key (assigned or delivered) with no assignment",
    run: (db) => db.$queryRaw`SELECT l.id FROM "LicenceInventory" l WHERE l.status IN ('assigned','delivered') AND NOT EXISTS (SELECT 1 FROM "LicenceAssignment" a WHERE a."inventoryId" = l.id)`,
  },
  {
    key: "assignment_on_free_key",
    name: "an assignment whose key is still available or reserved",
    run: (db) => db.$queryRaw`SELECT a.id FROM "LicenceAssignment" a JOIN "LicenceInventory" l ON l.id = a."inventoryId" WHERE l.status IN ('available','reserved')`,
  },
  {
    key: "sold_key_other_line",
    name: "a sold key that points at a different order line than its assignment",
    run: (db) => db.$queryRaw`SELECT l.id FROM "LicenceInventory" l JOIN "LicenceAssignment" a ON a."inventoryId" = l.id WHERE l.status IN ('assigned','delivered') AND l."reservedForOrderItemId" IS DISTINCT FROM a."orderItemId"`,
  },
  {
    key: "available_with_reservation",
    name: "an available key that still carries a reservation",
    run: (db) => db.$queryRaw`SELECT id FROM "LicenceInventory" WHERE status = 'available' AND ("reservedForOrderItemId" IS NOT NULL OR "reservedUntil" IS NOT NULL)`,
  },
  {
    key: "reserved_without_line",
    name: "a reserved key without an order line or expiry",
    run: (db) => db.$queryRaw`SELECT id FROM "LicenceInventory" WHERE status = 'reserved' AND ("reservedForOrderItemId" IS NULL OR "reservedUntil" IS NULL)`,
  },
  {
    key: "held_for_ended_order",
    name: "a key held for an order that ended unpaid",
    run: (db) => db.$queryRaw`SELECT l.id FROM "LicenceInventory" l JOIN "OrderItem" i ON i.id = l."reservedForOrderItemId" JOIN "Order" o ON o.id = i."orderId"
      WHERE l.status = 'reserved' AND o.status IN ('failed','cancelled','refunded')`,
  },
  // every unit of a fulfilled line is either a live licence or one that was deliberately withdrawn (revokedAt: refund or invalidation). A key
  // that was REPLACED (a LicenceReport with status 'replaced') is history, not a unit: its replacement is the unit, so it is not counted.
  {
    key: "fulfilled_line_count",
    name: "a fulfilled order line whose live plus withdrawn licences are not its quantity",
    run: (db) => db.$queryRaw`SELECT i.id FROM "OrderItem" i JOIN "Order" o ON o.id = i."orderId"
      WHERE o."fulfilmentStatus" = 'fulfilled'
        AND (SELECT COUNT(*) FROM "LicenceAssignment" a WHERE a."orderItemId" = i.id AND NOT EXISTS (SELECT 1 FROM "LicenceReport" r WHERE r."assignmentId" = a.id AND r.status = 'replaced')) <> i.quantity`,
  },
  // (the replacement may itself be reported and withdrawn later, so only what can never change afterwards is checked)
  {
    key: "replacement_inconsistent",
    name: "a replaced report whose old key is not withdrawn and invalid, or whose replacement is missing, on another line, or the same key",
    run: (db) => db.$queryRaw`SELECT r.id FROM "LicenceReport" r
        JOIN "LicenceAssignment" old ON old.id = r."assignmentId" JOIN "LicenceInventory" oi ON oi.id = old."inventoryId"
        LEFT JOIN "LicenceAssignment" nw ON nw.id = r."replacementAssignmentId"
      WHERE r.status = 'replaced'
        AND (old."revokedAt" IS NULL OR oi.status <> 'invalid' OR nw.id IS NULL OR nw."orderItemId" <> old."orderItemId" OR nw."inventoryId" = old."inventoryId")`,
  },
  {
    key: "withdrawn_still_sold",
    name: "a withdrawn assignment whose key is still sold (assigned or delivered)",
    run: (db) => db.$queryRaw`SELECT a.id FROM "LicenceAssignment" a JOIN "LicenceInventory" l ON l.id = a."inventoryId" WHERE a."revokedAt" IS NOT NULL AND l.status IN ('assigned','delivered')`,
  },
  {
    key: "refund_total_mismatch",
    name: "a refunded or partially refunded payment whose succeeded refunds do not add up",
    run: (db) => db.$queryRaw`SELECT p.id FROM "Payment" p WHERE p.status IN ('refunded','partially_refunded')
      AND (p.status = 'refunded') <> ((SELECT COALESCE(SUM(r."amountCents"),0) FROM "Refund" r WHERE r."paymentId" = p.id AND r.status = 'succeeded') = p."amountCents")`,
  },
  {
    key: "over_refunded",
    name: "a payment refunded beyond what was paid",
    run: (db) => db.$queryRaw`SELECT p.id FROM "Payment" p WHERE (SELECT COALESCE(SUM(r."amountCents"),0) FROM "Refund" r WHERE r."paymentId" = p.id AND r.status IN ('requested','processing','succeeded')) > p."amountCents"`,
  },
  {
    key: "assignment_unfulfilled_order",
    name: "an assignment on an order that is not fulfilled",
    run: (db) => db.$queryRaw`SELECT a.id FROM "LicenceAssignment" a JOIN "OrderItem" i ON i.id = a."orderItemId" JOIN "Order" o ON o.id = i."orderId" WHERE o."fulfilmentStatus" <> 'fulfilled'`,
  },
  {
    key: "licence_other_product",
    name: "a licence for a different product than its order line",
    run: (db) => db.$queryRaw`SELECT a.id FROM "LicenceAssignment" a JOIN "LicenceInventory" l ON l.id = a."inventoryId" JOIN "OrderItem" i ON i.id = a."orderItemId" WHERE i."variantId" IS DISTINCT FROM l."variantId"`,
  },
  {
    key: "key_without_ciphertext",
    name: "a key stocked without its encrypted value or fingerprint",
    run: (db) => db.$queryRaw`SELECT id FROM "LicenceInventory" WHERE "keyCiphertext" = '' OR "keyFingerprint" = ''`,
  },
  // total = available + reserved + sold + disabled, per product, straight from the rows (reported per product id)
  {
    key: "stock_states_sum",
    name: "a product whose key total is not the sum of its key states",
    run: (db) => db.$queryRaw`SELECT "variantId" AS id FROM "LicenceInventory" GROUP BY "variantId"
      HAVING COUNT(*) <> COUNT(*) FILTER (WHERE status IN ('available','reserved','assigned','delivered','revoked','invalid'))`,
  },
];

export interface IntegrityViolation {
  check: IntegrityCheck;
  /** Offending row ids, sorted. */
  ids: string[];
}

/** Runs every check. Empty when the data is consistent. */
export async function findIntegrityViolations(db: Db): Promise<IntegrityViolation[]> {
  const out: IntegrityViolation[] = [];
  for (const check of INTEGRITY_CHECKS) {
    const rows = await check.run(db);
    if (rows.length) out.push({ check, ids: rows.map((r) => String(r.id)).sort() });
  }
  return out;
}

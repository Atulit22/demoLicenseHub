// "Can the database be in an impossible state?" as SQL. Each query returns the offending rows; an empty list for every
// query means the licence inventory and the orders agree. Test-only: used after every step of the lifecycle tests.

import type { TestDatabase } from "./testdb";

const CHECKS: Record<string, string> = {
  "a sold key (assigned or delivered) with no assignment": `
    SELECT l.id FROM "LicenceInventory" l WHERE l.status IN ('assigned','delivered') AND NOT EXISTS (SELECT 1 FROM "LicenceAssignment" a WHERE a."inventoryId" = l.id)`,
  "an assignment whose key is still available or reserved": `
    SELECT a.id FROM "LicenceAssignment" a JOIN "LicenceInventory" l ON l.id = a."inventoryId" WHERE l.status IN ('available','reserved')`,
  "a sold key that points at a different order line than its assignment": `
    SELECT l.id FROM "LicenceInventory" l JOIN "LicenceAssignment" a ON a."inventoryId" = l.id WHERE l.status IN ('assigned','delivered') AND l."reservedForOrderItemId" IS DISTINCT FROM a."orderItemId"`,
  "an available key that still carries a reservation": `
    SELECT id FROM "LicenceInventory" WHERE status = 'available' AND ("reservedForOrderItemId" IS NOT NULL OR "reservedUntil" IS NOT NULL)`,
  "a reserved key without an order line or expiry": `
    SELECT id FROM "LicenceInventory" WHERE status = 'reserved' AND ("reservedForOrderItemId" IS NULL OR "reservedUntil" IS NULL)`,
  "a key held for an order that ended unpaid": `
    SELECT l.id FROM "LicenceInventory" l JOIN "OrderItem" i ON i.id = l."reservedForOrderItemId" JOIN "Order" o ON o.id = i."orderId"
    WHERE l.status = 'reserved' AND o.status IN ('failed','cancelled','refunded')`,
  // every unit of a fulfilled line is either a live licence or one that was deliberately withdrawn (revokedAt: refund or invalidation). A key
  // that was REPLACED (a LicenceReport with status 'replaced') is history, not a unit: its replacement is the unit, so it is not counted.
  "a fulfilled order line whose live plus withdrawn licences are not its quantity": `
    SELECT i.id FROM "OrderItem" i JOIN "Order" o ON o.id = i."orderId"
    WHERE o."fulfilmentStatus" = 'fulfilled'
      AND (SELECT COUNT(*) FROM "LicenceAssignment" a WHERE a."orderItemId" = i.id AND NOT EXISTS (SELECT 1 FROM "LicenceReport" r WHERE r."assignmentId" = a.id AND r.status = 'replaced')) <> i.quantity`,
  // (the replacement may itself be reported and withdrawn later, so only what can never change afterwards is checked)
  "a replaced report whose old key is not withdrawn and invalid, or whose replacement is missing, on another line, or the same key": `
    SELECT r.id FROM "LicenceReport" r
      JOIN "LicenceAssignment" old ON old.id = r."assignmentId" JOIN "LicenceInventory" oi ON oi.id = old."inventoryId"
      LEFT JOIN "LicenceAssignment" nw ON nw.id = r."replacementAssignmentId"
    WHERE r.status = 'replaced'
      AND (old."revokedAt" IS NULL OR oi.status <> 'invalid' OR nw.id IS NULL OR nw."orderItemId" <> old."orderItemId" OR nw."inventoryId" = old."inventoryId")`,
  "a withdrawn assignment whose key is still sold (assigned or delivered)": `
    SELECT a.id FROM "LicenceAssignment" a JOIN "LicenceInventory" l ON l.id = a."inventoryId" WHERE a."revokedAt" IS NOT NULL AND l.status IN ('assigned','delivered')`,
  "a refunded or partially refunded payment whose succeeded refunds do not add up": `
    SELECT p.id FROM "Payment" p WHERE p.status IN ('refunded','partially_refunded')
      AND (p.status = 'refunded') <> ((SELECT COALESCE(SUM(r."amountCents"),0) FROM "Refund" r WHERE r."paymentId" = p.id AND r.status = 'succeeded') = p."amountCents")`,
  "a payment refunded beyond what was paid": `
    SELECT p.id FROM "Payment" p WHERE (SELECT COALESCE(SUM(r."amountCents"),0) FROM "Refund" r WHERE r."paymentId" = p.id AND r.status IN ('requested','processing','succeeded')) > p."amountCents"`,
  "an assignment on an order that is not fulfilled": `
    SELECT a.id FROM "LicenceAssignment" a JOIN "OrderItem" i ON i.id = a."orderItemId" JOIN "Order" o ON o.id = i."orderId" WHERE o."fulfilmentStatus" <> 'fulfilled'`,
  "a licence for a different product than its order line": `
    SELECT a.id FROM "LicenceAssignment" a JOIN "LicenceInventory" l ON l.id = a."inventoryId" JOIN "OrderItem" i ON i.id = a."orderItemId" WHERE i."variantId" IS DISTINCT FROM l."variantId"`,
  "a key stocked without its encrypted value or fingerprint": `
    SELECT id FROM "LicenceInventory" WHERE "keyCiphertext" = '' OR "keyFingerprint" = ''`,
};

/** Returns a description of every violated invariant (empty when the data is consistent). */
export async function inventoryViolations(t: TestDatabase): Promise<string[]> {
  const out: string[] = [];
  for (const [name, sql] of Object.entries(CHECKS)) {
    const { rows } = await t.sql(sql);
    if (rows.length) out.push(`${name}: ${rows.length} (${rows.slice(0, 3).map((r) => r.id).join(", ")})`);
  }
  // total = available + reserved + sold + disabled, per product, straight from the rows
  const { rows } = await t.sql(`
    SELECT "variantId", COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE status='available')::int + COUNT(*) FILTER (WHERE status='reserved')::int + COUNT(*) FILTER (WHERE status IN ('assigned','delivered'))::int + COUNT(*) FILTER (WHERE status IN ('revoked','invalid'))::int AS parts
    FROM "LicenceInventory" GROUP BY "variantId"`);
  for (const r of rows) if (r.total !== r.parts) out.push(`product ${r.variantId}: total ${r.total} <> sum of states ${r.parts}`);
  return out;
}

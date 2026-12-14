// Key reservation primitives, shared by order creation (orders.ts) and fulfilment (licences.ts). They live here so
// neither of those modules has to import the other. Nothing about the behaviour differs from when they sat in
// licences.ts: keys are picked with FOR UPDATE SKIP LOCKED, so two buyers can never be handed the same key.

import { Prisma } from "../db/prisma";
import { LicenceError } from "../commerce/licence";
import { orderIdsOfItems, recordFulfilmentEvents } from "./fulfilmentEvents";

export const RESERVATION_TTL_MS = 15 * 60 * 1000;

export interface LineRequest {
  orderItemId: string;
  variantId: string;
  quantity: number;
}

/**
 * Reserves keys for every line inside the caller's transaction, all or nothing. Throws LicenceError
 * insufficient_stock when any line cannot be covered; the caller's transaction then rolls everything back.
 */
export async function reserveInTransaction(tx: Prisma.TransactionClient, lines: readonly LineRequest[], now: Date, ttlMs: number, actor = "system"): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (const line of lines) {
    if (!Number.isInteger(line.quantity) || line.quantity < 1) throw new LicenceError("insufficient_stock", "quantity must be a positive whole number");
    const picked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "LicenceInventory"
      WHERE "variantId" = ${line.variantId}
        AND ("status" = 'available' OR ("status" = 'reserved' AND "reservedUntil" <= ${now}))
        AND ("expiresAt" IS NULL OR "expiresAt" > ${now})
      ORDER BY "createdAt", id
      LIMIT ${line.quantity}
      FOR UPDATE SKIP LOCKED`;
    if (picked.length < line.quantity) throw new LicenceError("insufficient_stock", `only ${picked.length} of ${line.quantity} available`);
    const ids = picked.map((r) => r.id);
    await tx.licenceInventory.updateMany({ where: { id: { in: ids } }, data: { status: "reserved", reservedUntil: new Date(now.getTime() + ttlMs), reservedForOrderItemId: line.orderItemId } });
    out.set(line.orderItemId, ids);
  }
  const orderOf = await orderIdsOfItems(tx, lines.map((l) => l.orderItemId));
  await recordFulfilmentEvents(tx, lines.flatMap((l) => (orderOf.has(l.orderItemId) ? [{ orderId: orderOf.get(l.orderItemId)!, orderItemId: l.orderItemId, type: "licence_reserved" as const, actor, detail: { quantity: l.quantity, licenceIds: out.get(l.orderItemId)! } }] : [])));
  return out;
}

// ---------- payment start ----------

/**
 * How long starting a payment holds an order's keys (the default; PAYMENT_HOLD_MINUTES overrides it, see commerce/config.ts).
 * It is longer than the 15 minute order hold on purpose: it has to cover the customer's time on the provider's payment page.
 */
export const PAYMENT_HOLD_MS = 30 * 60 * 1000;

export interface HeldLine {
  id: string;
  variantId: string;
  quantity: number;
}

export type HoldCheck = { ok: true; keyIds: string[] } | { ok: false; reason: "missing" | "not_reserved" | "wrong_product" | "wrong_quantity" | "expired" };

/**
 * Locks and checks the keys an order holds, inside the caller's transaction (which must already hold the order lock).
 *
 * Every line must have EXACTLY its quantity of keys that are `reserved` for that line, for the line's own product, with a hold
 * that has not run out at `now`. The rows are locked FOR UPDATE (in id order) until the transaction ends, so while the caller
 * decides: the expiry sweep skips them (releaseExpiredReservations uses SKIP LOCKED), another buyer's reserve skips them, and a
 * sweep or buyer that got there first has already changed the rows, which this read then sees (a missing or reassigned key is
 * `missing`, never a stale success). A line whose product has NO inventory rows at all is a manual-fulfilment line and needs no hold. Nothing is written here.
 */
export async function lockAndCheckHold(tx: Prisma.TransactionClient, lines: readonly HeldLine[], now: Date): Promise<HoldCheck> {
  if (lines.length === 0) return { ok: false, reason: "missing" };
  const rows = await tx.$queryRaw<{ id: string; variantId: string; status: string; reservedUntil: Date | null; reservedForOrderItemId: string }[]>(Prisma.sql`
    SELECT id, "variantId", status::text AS status, "reservedUntil", "reservedForOrderItemId" FROM "LicenceInventory"
    WHERE "reservedForOrderItemId" IN (${Prisma.join(lines.map((l) => l.id))})
    ORDER BY id
    FOR UPDATE`);
  const byLine = new Map<string, typeof rows>();
  for (const r of rows) byLine.set(r.reservedForOrderItemId, [...(byLine.get(r.reservedForOrderItemId) ?? []), r]);
  for (const line of lines) {
    const keys = byLine.get(line.id) ?? [];
    if (keys.length === 0) {
      // MANUAL-FULFILMENT LINE: a product with no licence inventory at all (Tresbizz does not pre-load keys) has nothing to hold; the team delivers
      // the licence by hand after payment. A product that DOES have inventory rows but holds none for this line has lost its hold: still "missing".
      if ((await tx.licenceInventory.count({ where: { variantId: line.variantId } })) === 0) continue;
      return { ok: false, reason: "missing" };
    }
    if (keys.some((k) => k.status !== "reserved")) return { ok: false, reason: "not_reserved" };
    if (keys.some((k) => k.variantId !== line.variantId)) return { ok: false, reason: "wrong_product" };
    if (keys.length !== line.quantity) return { ok: false, reason: "wrong_quantity" };
    if (keys.some((k) => k.reservedUntil === null || k.reservedUntil <= now)) return { ok: false, reason: "expired" };
  }
  return { ok: true, keyIds: rows.map((r) => r.id) };
}

/** Lengthens the given (already locked and checked) holds to `until`. A hold is never shortened. */
export async function extendHold(tx: Prisma.TransactionClient, keyIds: readonly string[], until: Date): Promise<void> {
  await tx.licenceInventory.updateMany({ where: { id: { in: [...keyIds] }, status: "reserved", reservedUntil: { lt: until } }, data: { reservedUntil: until } });
}

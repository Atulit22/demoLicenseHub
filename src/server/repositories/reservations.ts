// Key reservation primitives, shared by order creation (orders.ts) and fulfilment (licences.ts). They live here so
// neither of those modules has to import the other. Nothing about the behaviour differs from when they sat in
// licences.ts: keys are picked with FOR UPDATE SKIP LOCKED, so two buyers can never be handed the same key.

import type { Prisma } from "../db/prisma";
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

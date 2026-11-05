// The fulfilment trail: one append-only row per step of an order's licence lifecycle (reserved, assigned = sold, delivered,
// released, order fulfilled, fulfilment failed). Call it inside the transaction that makes the change, so the trail and the
// change commit or roll back together. `detail` takes counts and key row ids only: never a key, ciphertext or fingerprint.

import type { Db, Prisma } from "../db/prisma";

export type FulfilmentEventType = "licence_reserved" | "licence_assigned" | "licence_delivered" | "reservation_released" | "licence_revoked" | "order_fulfilled" | "fulfilment_failed";

export interface FulfilmentEventInput {
  orderId: string;
  orderItemId?: string | null;
  type: FulfilmentEventType;
  /** "system", "customer:<id>", "admin:<id>", "webhook:<provider>" */
  actor: string;
  detail?: Prisma.InputJsonObject;
}

export async function recordFulfilmentEvents(db: Db, events: readonly FulfilmentEventInput[]): Promise<void> {
  if (events.length === 0) return;
  await db.fulfilmentEvent.createMany({ data: events.map((e) => ({ orderId: e.orderId, orderItemId: e.orderItemId ?? null, type: e.type, actor: e.actor, detail: e.detail ?? {} })) });
}

/** The order each item belongs to. An unknown item is simply absent (nothing to attach an event to). */
export async function orderIdsOfItems(db: Db, itemIds: readonly string[]): Promise<Map<string, string>> {
  if (itemIds.length === 0) return new Map();
  const rows = await db.orderItem.findMany({ where: { id: { in: [...itemIds] } }, select: { id: true, orderId: true } });
  return new Map(rows.map((r) => [r.id, r.orderId]));
}

/** One `reservation_released` event per order item that gave keys back. */
export async function recordReleases(db: Db, keys: readonly { id: string; reservedForOrderItemId: string | null }[], reason: string, actor: string): Promise<void> {
  const byItem = new Map<string, string[]>();
  for (const k of keys) if (k.reservedForOrderItemId) byItem.set(k.reservedForOrderItemId, [...(byItem.get(k.reservedForOrderItemId) ?? []), k.id]);
  const orderOf = await orderIdsOfItems(db, [...byItem.keys()]);
  await recordFulfilmentEvents(
    db,
    [...byItem].flatMap(([itemId, ids]) => (orderOf.has(itemId) ? [{ orderId: orderOf.get(itemId)!, orderItemId: itemId, type: "reservation_released" as const, actor, detail: { reason, quantity: ids.length, licenceIds: ids } }] : [])),
  );
}

// Licence inventory persistence and order fulfilment. The inventory is EMPTY: nothing here creates a key
// except `stockLicenceKey`, which stores one a supplier actually supplied (encrypted, fingerprinted).
//
// Two orders can never get the same key:
//   1. keys are picked with `FOR UPDATE SKIP LOCKED`, so a concurrent transaction skips rows another one is
//      already taking (it takes the next key, or sees a shortage) instead of waiting for or duplicating them;
//   2. LicenceAssignment.inventoryId is UNIQUE, so even buggy code cannot assign one key twice.
// Reservation + assignment + the order's fulfilment state change happen in one transaction: a shortage on
// any line rolls back every line, and the key never leaves the pool.

import { inTransaction, isUniqueViolation, type Db, type Prisma, type PrismaClient } from "../db/prisma";
import { LicenceError } from "../commerce/licence";
import { setFulfilmentStatus, transitionOrder, type Actor, type Order } from "../commerce/order";
import { encryptSecret, fingerprintSecret } from "../commerce/security";
import { assertLicenceTransition } from "../commerce/status";
import { log } from "../logger";
import { getOrderById, lockOrder, persistOrderChange } from "./orders";

export const RESERVATION_TTL_MS = 15 * 60 * 1000;

export async function stockLicenceKey(
  db: Db,
  input: { variantId: string; supplierId?: string | null; supplierProductId?: string | null; plaintextKey: string; acquisitionCostCents?: number | null; currency?: string | null },
  encryptionKey: Buffer,
): Promise<{ id: string }> {
  if (!input.plaintextKey || !input.plaintextKey.trim()) throw new LicenceError("empty_key");
  try {
    return await db.licenceInventory.create({
      data: {
        variantId: input.variantId,
        supplierId: input.supplierId ?? null,
        supplierProductId: input.supplierProductId ?? null,
        keyCiphertext: encryptSecret(input.plaintextKey.trim(), encryptionKey),
        keyFingerprint: fingerprintSecret(input.plaintextKey, encryptionKey),
        acquisitionCostCents: input.acquisitionCostCents ?? null,
        currency: input.currency ?? null,
      },
      select: { id: true },
    });
  } catch (e) {
    if (isUniqueViolation(e, "keyFingerprint")) throw new LicenceError("duplicate_key", "this licence is already in the inventory");
    throw e;
  }
}

/** Keys that can be sold now: available, plus reservations that have run out. */
export function countAvailable(db: Db, variantId: string, now: Date): Promise<number> {
  return db.licenceInventory.count({ where: { variantId, OR: [{ status: "available" }, { status: "reserved", reservedUntil: { lte: now } }] } });
}

export async function releaseExpiredReservations(db: Db, now: Date): Promise<number> {
  return (await db.licenceInventory.updateMany({ where: { status: "reserved", reservedUntil: { lte: now } }, data: { status: "available", reservedUntil: null, reservedForOrderItemId: null } })).count;
}

export interface LineRequest {
  orderItemId: string;
  variantId: string;
  quantity: number;
}

/**
 * Reserves keys for every line inside the caller's transaction, all or nothing. Throws LicenceError
 * insufficient_stock when any line cannot be covered; the caller's transaction then rolls everything back.
 */
export async function reserveInTransaction(tx: Prisma.TransactionClient, lines: readonly LineRequest[], now: Date, ttlMs: number): Promise<Map<string, string[]>> {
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
  return out;
}

/** Turns an order item's live reservations into assignments inside the caller's transaction. */
export async function assignInTransaction(tx: Prisma.TransactionClient, orderItemId: string, now: Date): Promise<string[]> {
  const held = await tx.licenceInventory.findMany({ where: { reservedForOrderItemId: orderItemId }, select: { id: true, status: true, reservedUntil: true } });
  if (held.some((k) => k.status === "assigned" || k.status === "delivered")) throw new LicenceError("already_assigned");
  const reserved = held.filter((k) => k.status === "reserved");
  if (reserved.length === 0) throw new LicenceError("no_reservation");
  if (reserved.some((k) => k.reservedUntil !== null && k.reservedUntil <= now)) throw new LicenceError("reservation_expired");
  for (const k of reserved) assertLicenceTransition(k.status, "assigned");
  const ids = reserved.map((k) => k.id);
  await tx.licenceAssignment.createMany({ data: ids.map((inventoryId) => ({ orderItemId, inventoryId, assignedAt: now })) });
  await tx.licenceInventory.updateMany({ where: { id: { in: ids } }, data: { status: "assigned", reservedUntil: null } });
  return ids;
}

export type FulfilOutcome = { ok: true; order: Order; already: boolean } | { ok: false; code: "order_not_found" | "order_not_ready" | "insufficient_stock" | "unfulfillable_item"; message?: string };

/**
 * Fulfils a paid order: reserve and assign a key for every unit, move fulfilment to `fulfilled` and the order
 * to `fulfilled`, all in one transaction. Repeating the call on a fulfilled order changes nothing. On shortage
 * everything rolls back, the order's fulfilment is then marked `failed` (for a human to act on), and no key
 * is invented.
 */
export async function fulfilOrder(client: PrismaClient, orderId: string, actor: Actor, now: Date, ttlMs = RESERVATION_TTL_MS): Promise<FulfilOutcome> {
  try {
    return await inTransaction(client, async (tx): Promise<FulfilOutcome> => {
      await lockOrder(tx, orderId);
      let order = await getOrderById(tx, orderId);
      if (!order) return { ok: false, code: "order_not_found" };
      if (order.fulfilmentStatus === "fulfilled") return { ok: true, order, already: true };
      if (order.status !== "paid" && order.status !== "processing") return { ok: false, code: "order_not_ready", message: `order is ${order.status}` };
      if (order.items.some((i) => !i.variantId)) return { ok: false, code: "unfulfillable_item", message: "an item no longer links to a product" };

      const before = order;
      if (order.status === "paid") order = transitionOrder(order, "processing", actor, "fulfilment started", now);
      if (order.fulfilmentStatus === "unfulfilled" || order.fulfilmentStatus === "failed") order = setFulfilmentStatus(order, "processing");

      const lines = order.items.map((i) => ({ orderItemId: i.id, variantId: i.variantId, quantity: i.quantity }));
      await reserveInTransaction(tx, lines, now, ttlMs);
      for (const l of lines) await assignInTransaction(tx, l.orderItemId, now);

      order = transitionOrder(setFulfilmentStatus(order, "fulfilled"), "fulfilled", actor, "licences assigned", now);
      await persistOrderChange(tx, before, order);
      return { ok: true, order, already: false };
    });
  } catch (e) {
    if (e instanceof LicenceError && e.code === "insufficient_stock") {
      log("warn", "fulfilment.insufficient_stock", { orderId });
      await markFulfilmentFailed(client, orderId, actor, now);
      return { ok: false, code: "insufficient_stock", message: e.message };
    }
    throw e;
  }
}

async function markFulfilmentFailed(client: PrismaClient, orderId: string, actor: Actor, now: Date): Promise<void> {
  await inTransaction(client, async (tx) => {
    await lockOrder(tx, orderId);
    const before = await getOrderById(tx, orderId);
    if (!before || before.fulfilmentStatus === "fulfilled") return;
    let after = before;
    if (after.status === "paid") after = transitionOrder(after, "processing", actor, "fulfilment started", now);
    if (after.fulfilmentStatus === "unfulfilled") after = setFulfilmentStatus(after, "processing");
    if (after.fulfilmentStatus === "processing") after = setFulfilmentStatus(after, "failed");
    await persistOrderChange(tx, before, after);
  });
}

// ---------- later lifecycle steps ----------

export function markDelivered(client: PrismaClient, orderItemId: string, now: Date): Promise<number> {
  return inTransaction(client, async (tx) => {
    const keys = await tx.licenceInventory.findMany({ where: { reservedForOrderItemId: orderItemId, status: "assigned" }, select: { id: true, status: true } });
    if (keys.length === 0) throw new LicenceError("not_found", "no assigned licences for this order item");
    for (const k of keys) assertLicenceTransition(k.status, "delivered");
    const ids = keys.map((k) => k.id);
    await tx.licenceInventory.updateMany({ where: { id: { in: ids } }, data: { status: "delivered" } });
    await tx.licenceAssignment.updateMany({ where: { inventoryId: { in: ids } }, data: { deliveredAt: now } });
    return ids.length;
  });
}

export function revokeLicenceKey(client: PrismaClient, inventoryId: string, now: Date): Promise<void> {
  return inTransaction(client, async (tx) => {
    const k = await tx.licenceInventory.findUnique({ where: { id: inventoryId }, select: { status: true } });
    if (!k) throw new LicenceError("not_found");
    assertLicenceTransition(k.status, "revoked");
    await tx.licenceInventory.update({ where: { id: inventoryId }, data: { status: "revoked" } });
    await tx.licenceAssignment.updateMany({ where: { inventoryId }, data: { revokedAt: now } });
  });
}

export async function invalidateLicenceKey(db: Db, inventoryId: string): Promise<void> {
  const k = await db.licenceInventory.findUnique({ where: { id: inventoryId }, select: { status: true } });
  if (!k) throw new LicenceError("not_found");
  assertLicenceTransition(k.status, "invalid");
  await db.licenceInventory.update({ where: { id: inventoryId }, data: { status: "invalid", reservedUntil: null } });
}

/** Releases an order item's reservation (not yet assigned) back to the pool. */
export async function releaseReservation(db: Db, orderItemId: string): Promise<number> {
  return (await db.licenceInventory.updateMany({ where: { reservedForOrderItemId: orderItemId, status: "reserved" }, data: { status: "available", reservedUntil: null, reservedForOrderItemId: null } })).count;
}

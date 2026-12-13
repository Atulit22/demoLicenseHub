// Licence inventory persistence and order fulfilment. The inventory is EMPTY: nothing here creates a key
// except `stockLicenceKey`, which stores one a supplier actually supplied (encrypted, fingerprinted).
//
// Two orders can never get the same key:
//   1. keys are picked with `FOR UPDATE SKIP LOCKED`, so a concurrent transaction skips rows another one is
//      already taking (it takes the next key, or sees a shortage) instead of waiting for or duplicating them;
//   2. LicenceAssignment.inventoryId is UNIQUE, so even buggy code cannot assign one key twice.
// Reservation + assignment + the order's fulfilment state change happen in one transaction: a shortage on
// any line rolls back every line, and the key never leaves the pool.

import { inTransaction, isUniqueViolation, Prisma, type Db, type PrismaClient } from "../db/prisma";
import { LicenceError } from "../commerce/licence";
import { setFulfilmentStatus, transitionOrder, type Actor, type Order } from "../commerce/order";
import { encryptSecret, fingerprintSecret } from "../commerce/security";
import { assertLicenceTransition } from "../commerce/status";
import { log } from "../logger";
import { fulfilmentDelayedEmail, licenceReadyEmail } from "../mail/templates";
import { enqueueEmail } from "./emailOutbox";
import { raiseException, resolveBySystem } from "./opsExceptions";
import { orderIdsOfItems, recordFulfilmentEvents, recordReleases } from "./fulfilmentEvents";
import { getOrderById, lockOrder, persistOrderChange } from "./orders";
import { RESERVATION_TTL_MS } from "./reservations";

export { RESERVATION_TTL_MS, reserveInTransaction, type LineRequest } from "./reservations";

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

/** Keys that can be sold now: available, plus reservations that have run out; never a key past its supplier-confirmed expiry. */
export function countAvailable(db: Db, variantId: string, now: Date): Promise<number> {
  return db.licenceInventory.count({ where: { variantId, AND: [{ OR: [{ status: "available" }, { status: "reserved", reservedUntil: { lte: now } }] }, { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }] } });
}

export function releaseExpiredReservations(client: PrismaClient, now: Date): Promise<number> {
  return inTransaction(client, async (tx) => {
    // Lock the lapsed rows and SKIP any another transaction holds: a payment start that is re-checking (and extending) a hold keeps its rows
    // locked until it commits, so the sweep can neither release a key the payment is about to rely on nor release it twice. Rows the
    // payment extended are no longer lapsed by the time they are looked at again.
    const lapsed = await tx.$queryRaw<{ id: string; reservedForOrderItemId: string | null }[]>`
      SELECT id, "reservedForOrderItemId" FROM "LicenceInventory"
      WHERE status = 'reserved' AND "reservedUntil" <= ${now}
      ORDER BY id
      FOR UPDATE SKIP LOCKED`;
    if (lapsed.length === 0) return 0;
    // Only the rows locked above are released, and only if they are still lapsed reservations.
    const released = await tx.licenceInventory.updateMany({ where: { id: { in: lapsed.map((k) => k.id) }, status: "reserved", reservedUntil: { lte: now } }, data: { status: "available", reservedUntil: null, reservedForOrderItemId: null } });
    await recordReleases(tx, lapsed, "reservation expired", "system");
    return released.count;
  });
}

/** Turns an order item's live reservations into assignments inside the caller's transaction. */
export async function assignInTransaction(tx: Prisma.TransactionClient, orderItemId: string, now: Date, actor = "system"): Promise<string[]> {
  const held = await tx.licenceInventory.findMany({ where: { reservedForOrderItemId: orderItemId }, select: { id: true, status: true, reservedUntil: true } });
  if (held.some((k) => k.status === "assigned" || k.status === "delivered")) throw new LicenceError("already_assigned");
  const reserved = held.filter((k) => k.status === "reserved");
  if (reserved.length === 0) throw new LicenceError("no_reservation");
  if (reserved.some((k) => k.reservedUntil !== null && k.reservedUntil <= now)) throw new LicenceError("reservation_expired");
  // A key whose supplier-confirmed term ended while it was held is never handed to a customer; the order's fulfilment fails visibly for a person to act on.
  const ended = await tx.licenceInventory.count({ where: { id: { in: reserved.map((k) => k.id) }, expiresAt: { lte: now } } });
  if (ended > 0) throw new LicenceError("reservation_expired", "a reserved licence passed its supplier-confirmed expiry before it could be delivered");
  for (const k of reserved) assertLicenceTransition(k.status, "assigned");
  const ids = reserved.map((k) => k.id);
  await tx.licenceAssignment.createMany({ data: ids.map((inventoryId) => ({ orderItemId, inventoryId, assignedAt: now, assignedBy: actor })) });
  await tx.licenceInventory.updateMany({ where: { id: { in: ids } }, data: { status: "assigned", reservedUntil: null } });
  const orderOf = await orderIdsOfItems(tx, [orderItemId]);
  if (orderOf.has(orderItemId)) await recordFulfilmentEvents(tx, [{ orderId: orderOf.get(orderItemId)!, orderItemId, type: "licence_assigned", actor, detail: { quantity: ids.length, licenceIds: ids } }]);
  return ids;
}

export type FulfilOutcome = { ok: true; order: Order; already: boolean } | { ok: false; code: "order_not_found" | "order_not_ready" | "insufficient_stock" | "unfulfillable_item" | "invalid_choice"; message?: string };

/** The keys a staff member explicitly selected, per order item: order item id -> inventory ids (exactly the item's quantity). EVERY line must be named. */
export type KeyChoice = Readonly<Record<string, readonly string[]>>;

/**
 * Makes `ids` the keys held for one order item (inside the caller's transaction, which holds the order lock), so a person's pick replaces the
 * system's. Every chosen key is locked and must be: this item's product, not past its supplier-confirmed expiry, and either in stock or
 * already held for THIS item (or a lapsed hold). Anything else (another buyer's hold, an assigned or revoked key, a different product, a
 * duplicate id, the wrong count) refuses the whole choice and changes nothing. Keys the item held that were not chosen go back to stock.
 */
async function chooseKeysInTransaction(tx: Prisma.TransactionClient, item: { id: string; variantId: string | null; quantity: number }, ids: readonly string[], now: Date, ttlMs: number, actor: string): Promise<void> {
  const refuse = (why: string): never => { throw new LicenceError("invalid_choice", why); };
  if (!item.variantId) return refuse("the item no longer links to a product");
  if (new Set(ids).size !== ids.length) return refuse("a key was chosen twice");
  if (ids.length !== item.quantity) return refuse(`this line needs exactly ${item.quantity} key${item.quantity === 1 ? "" : "s"}`);
  const rows = await tx.$queryRaw<{ id: string; variantId: string; status: string; reservedUntil: Date | null; reservedForOrderItemId: string | null; expiresAt: Date | null }[]>(Prisma.sql`
    SELECT id, "variantId", status::text AS status, "reservedUntil", "reservedForOrderItemId", "expiresAt" FROM "LicenceInventory"
    WHERE id IN (${Prisma.join([...ids])})
    ORDER BY id
    FOR UPDATE`);
  if (rows.length !== ids.length) return refuse("a chosen key does not exist");
  for (const k of rows) {
    if (k.variantId !== item.variantId) return refuse("a chosen key belongs to a different product");
    if (k.expiresAt !== null && k.expiresAt <= now) return refuse("a chosen key is past its supplier-confirmed expiry");
    const mine = k.status === "reserved" && k.reservedForOrderItemId === item.id;
    const lapsed = k.status === "reserved" && k.reservedUntil !== null && k.reservedUntil <= now;
    if (!(k.status === "available" || mine || lapsed)) return refuse("a chosen key is not in stock");
  }
  const releasing = await tx.licenceInventory.findMany({ where: { reservedForOrderItemId: item.id, status: "reserved", id: { notIn: [...ids] } }, select: { id: true, reservedForOrderItemId: true } });
  if (releasing.length) {
    await tx.licenceInventory.updateMany({ where: { id: { in: releasing.map((k) => k.id) }, status: "reserved" }, data: { status: "available", reservedUntil: null, reservedForOrderItemId: null } });
    await recordReleases(tx, releasing, "replaced by a key chosen by staff", actor);
  }
  await tx.licenceInventory.updateMany({ where: { id: { in: [...ids] } }, data: { status: "reserved", reservedUntil: new Date(now.getTime() + ttlMs), reservedForOrderItemId: item.id } });
  const orderOf = await orderIdsOfItems(tx, [item.id]);
  if (orderOf.has(item.id)) await recordFulfilmentEvents(tx, [{ orderId: orderOf.get(item.id)!, orderItemId: item.id, type: "licence_reserved", actor, detail: { quantity: ids.length, licenceIds: [...ids], chosenBy: "staff" } }]);
}

/**
 * Fulfils a PAID order with the keys a staff member explicitly selected (manual fulfilment): the ONLY place a key is assigned to a customer.
 * Nothing calls this from payment confirmation, a webhook, a capture or a job; only the administrator approval endpoint does
 * (see the guard test in manualFulfilment.integration.ts). `choice` must name every order line with exactly its quantity of keys; a missing
 * or partial selection completes nothing. Each chosen key is locked and validated in the transaction, then assigned to the order item with
 * the staff member and time recorded. Repeating the call on a fulfilled order changes nothing, and two simultaneous approvals assign once.
 */
export async function fulfilOrder(client: PrismaClient, orderId: string, actor: Actor, now: Date, ttlMs = RESERVATION_TTL_MS, notify: { siteUrl: string | null } | undefined, choice: KeyChoice | undefined): Promise<FulfilOutcome> {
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
      // EXPLICIT SELECTION IS REQUIRED. The keys held at checkout are a stock hold, not a choice: they are assigned only if staff select them.
      const known = new Set(order.items.map((i) => i.id));
      if (!choice || Object.keys(choice).some((k) => !known.has(k))) throw new LicenceError("invalid_choice", "select the licence key for every line of this order");
      if (order.items.some((i) => !choice[i.id] || choice[i.id].length === 0)) throw new LicenceError("invalid_choice", "select the licence key for every line of this order");
      for (const i of order.items) await chooseKeysInTransaction(tx, i, choice[i.id], now, ttlMs, actor.id);
      for (const l of lines) await assignInTransaction(tx, l.orderItemId, now, actor.id);

      order = transitionOrder(setFulfilmentStatus(order, "fulfilled"), "fulfilled", actor, "licences assigned", now);
      await persistOrderChange(tx, before, order);
      await recordFulfilmentEvents(tx, [{ orderId, type: "order_fulfilled", actor: actor.id, detail: { items: lines.length, units: lines.reduce((n, l) => n + l.quantity, 0) } }]);
      if (notify) {
        // In this transaction: the customer is told if and only if the licence really was assigned, and a failure raised earlier closes itself.
        await resolveBySystem(tx, `fulfilment_failed:${orderId}`, "fulfilment succeeded on retry", now);
        const customer = await tx.customer.findUnique({ where: { id: order.customerId }, select: { email: true } });
        if (customer) {
          const mail = licenceReadyEmail({ orderNumber: order.orderNumber, totalCents: order.totalCents, currency: order.currency }, notify.siteUrl);
          await enqueueEmail(tx, { template: "licence_ready", to: customer.email, subject: mail.subject, text: mail.text, html: mail.html, dedupeKey: `licence-ready:${orderId}`, orderId }, now);
        }
      }
      return { ok: true, order, already: false };
    });
  } catch (e) {
    if (e instanceof LicenceError && e.code === "invalid_choice") return { ok: false, code: "invalid_choice", message: e.message };
    if (e instanceof LicenceError && e.code === "insufficient_stock") {
      log("warn", "fulfilment.insufficient_stock", { orderId });
      await markFulfilmentFailed(client, orderId, actor, now, notify);
      return { ok: false, code: "insufficient_stock", message: e.message };
    }
    throw e;
  }
}

async function markFulfilmentFailed(client: PrismaClient, orderId: string, actor: Actor, now: Date, notify?: { siteUrl: string | null }): Promise<void> {
  await inTransaction(client, async (tx) => {
    await lockOrder(tx, orderId);
    const before = await getOrderById(tx, orderId);
    if (!before || before.fulfilmentStatus === "fulfilled") return;
    let after = before;
    if (after.status === "paid") after = transitionOrder(after, "processing", actor, "fulfilment started", now);
    if (after.fulfilmentStatus === "unfulfilled") after = setFulfilmentStatus(after, "processing");
    if (after.fulfilmentStatus === "processing") after = setFulfilmentStatus(after, "failed");
    await persistOrderChange(tx, before, after);
    await recordFulfilmentEvents(tx, [{ orderId, type: "fulfilment_failed", actor: actor.id, detail: { reason: "insufficient_stock" } }]);
    if (notify) {
      // The customer has paid and has no licence: a person must act (restock, then retry), and the customer hears about the delay now.
      await raiseException(tx, { type: "fulfilment_failed", severity: "critical", summary: `Order ${before.orderNumber} is paid but its licence could not be assigned (not enough stock). Restock, then retry fulfilment from the order page.`, orderId, detail: { reason: "insufficient_stock" }, dedupeKey: `fulfilment_failed:${orderId}` });
      const customer = await tx.customer.findUnique({ where: { id: before.customerId }, select: { email: true } });
      if (customer) {
        const mail = fulfilmentDelayedEmail({ orderNumber: before.orderNumber, totalCents: before.totalCents, currency: before.currency }, notify.siteUrl);
        await enqueueEmail(tx, { template: "fulfilment_delayed", to: customer.email, subject: mail.subject, text: mail.text, html: mail.html, dedupeKey: `fulfilment-delayed:${orderId}`, orderId }, now);
      }
    }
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
    const orderOf = await orderIdsOfItems(tx, [orderItemId]);
    if (orderOf.has(orderItemId)) await recordFulfilmentEvents(tx, [{ orderId: orderOf.get(orderItemId)!, orderItemId, type: "licence_delivered", actor: "system", detail: { quantity: ids.length, licenceIds: ids } }]);
    return ids.length;
  });
}

/**
 * Marks ONE assigned key delivered: the key a customer has just been shown. An order line with several units has one key per
 * unit, and showing one of them must not mark the others delivered. Returns false when it was already delivered (or is not
 * assigned), so a concurrent reveal changes nothing twice.
 */
export function markLicenceDelivered(client: PrismaClient, inventoryId: string, now: Date, actor: string): Promise<boolean> {
  return inTransaction(client, async (tx) => {
    const done = await tx.licenceInventory.updateMany({ where: { id: inventoryId, status: "assigned" }, data: { status: "delivered" } });
    if (done.count !== 1) return false;
    const a = await tx.licenceAssignment.update({ where: { inventoryId }, data: { deliveredAt: now }, select: { orderItemId: true } });
    const orderOf = await orderIdsOfItems(tx, [a.orderItemId]);
    if (orderOf.has(a.orderItemId)) await recordFulfilmentEvents(tx, [{ orderId: orderOf.get(a.orderItemId)!, orderItemId: a.orderItemId, type: "licence_delivered", actor, detail: { quantity: 1, licenceIds: [inventoryId] } }]);
    return true;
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
export function releaseReservation(client: PrismaClient, orderItemId: string, actor = "system"): Promise<number> {
  return inTransaction(client, async (tx) => {
    const held = await tx.licenceInventory.findMany({ where: { reservedForOrderItemId: orderItemId, status: "reserved" }, select: { id: true, reservedForOrderItemId: true } });
    if (held.length === 0) return 0;
    const released = await tx.licenceInventory.updateMany({ where: { id: { in: held.map((k) => k.id) }, status: "reserved" }, data: { status: "available", reservedUntil: null, reservedForOrderItemId: null } });
    await recordReleases(tx, held, "released", actor);
    return released.count;
  });
}

/**
 * Manual fulfilment, replacement of a REPORTED key: assigns the ONE key a staff member chose to an order line that already holds other keys.
 * Together with `assignInTransaction` this is the only code that creates a LicenceAssignment (guard test in manualFulfilment.integration.ts):
 * nothing picks a replacement by itself. The chosen key is locked and must be this line's product, not past its supplier-confirmed expiry and
 * in stock (or a lapsed hold); a key reserved for another buyer, assigned, withdrawn or of another product refuses the choice and changes nothing.
 * Returns the new assignment id. The key stays `assigned` until the customer reveals it, exactly like a first delivery.
 */
export async function assignChosenReplacementInTransaction(tx: Prisma.TransactionClient, item: { id: string; variantId: string | null }, inventoryId: string, now: Date, actor: string): Promise<string> {
  const refuse = (why: string): never => { throw new LicenceError("invalid_choice", why); };
  if (!item.variantId) return refuse("the item no longer links to a product");
  const rows = await tx.$queryRaw<{ variantId: string; status: string; reservedUntil: Date | null; expiresAt: Date | null }[]>(Prisma.sql`
    SELECT "variantId", status::text AS status, "reservedUntil", "expiresAt" FROM "LicenceInventory" WHERE id = ${inventoryId} FOR UPDATE`);
  const k = rows[0];
  if (!k) return refuse("the chosen key does not exist");
  if (k.variantId !== item.variantId) return refuse("the chosen key belongs to a different product");
  if (k.expiresAt !== null && k.expiresAt <= now) return refuse("the chosen key is past its supplier-confirmed expiry");
  const lapsed = k.status === "reserved" && k.reservedUntil !== null && k.reservedUntil <= now;
  if (!(k.status === "available" || lapsed)) return refuse("the chosen key is not in stock");
  // The same order as a first delivery: the key is HELD FOR THIS LINE first (the database refuses an assignment to a line the key is not held for),
  // then the assignment is created, then the key becomes `assigned`.
  if (k.status === "available") assertLicenceTransition("available", "reserved");
  await tx.licenceInventory.update({ where: { id: inventoryId }, data: { status: "reserved", reservedUntil: new Date(now.getTime() + 60_000), reservedForOrderItemId: item.id } });
  const created = await tx.licenceAssignment.create({ data: { orderItemId: item.id, inventoryId, assignedAt: now, assignedBy: actor }, select: { id: true } });
  assertLicenceTransition("reserved", "assigned");
  await tx.licenceInventory.update({ where: { id: inventoryId }, data: { status: "assigned", reservedUntil: null } });
  const orderOf = await orderIdsOfItems(tx, [item.id]);
  if (orderOf.has(item.id)) await recordFulfilmentEvents(tx, [{ orderId: orderOf.get(item.id)!, orderItemId: item.id, type: "licence_assigned", actor, detail: { reason: "replacement for a reported key", quantity: 1, licenceIds: [inventoryId], chosenBy: "staff" } }]);
  return created.id;
}

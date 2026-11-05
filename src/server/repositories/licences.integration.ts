// Licence inventory against real PostgreSQL. The keys below are obviously synthetic test strings that exist
// only in this throw-away database; no product's licence format is imitated.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { LicenceError } from "../commerce/licence";
import { decryptSecret } from "../commerce/security";
import { parseTaxConfig } from "../commerce/tax";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, createCustomer, createVariant, ENABLED_ENV, NOW, TEST_KEY } from "../testing/fixtures";
import { addCartItem, getOrCreateCart } from "./carts";
import { assignInTransaction, countAvailable, fulfilOrder, invalidateLicenceKey, markDelivered, releaseExpiredReservations, releaseReservation, reserveInTransaction, revokeLicenceKey, stockLicenceKey } from "./licences";
import { createOrderFromCart, getOrderById } from "./orders";
import { inTransaction } from "../db/prisma";

let t: TestDatabase;
before(async () => {
  t = await startTestDatabase();
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  await t.reset();
});

const MIN = 60_000;
const stock = async (variantId: string, n: number, prefix = "TEST-KEY") => {
  for (let i = 0; i < n; i++) await stockLicenceKey(t.db, { variantId, plaintextKey: `${prefix}-${variantId.slice(-6)}-${i}` }, TEST_KEY);
};
const statuses = async () => (await t.db.licenceInventory.findMany({ select: { status: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] })).map((k) => k.status);

let seq = 0;
/** An order for `quantity` units of `variantId`, already paid (state set directly: payment flow is tested elsewhere). */
async function paidOrder(publicId: string, quantity: number) {
  const n = ++seq;
  const customerId = await createCustomer(t.db, `l${n}@example.test`);
  await getOrCreateCart(t.db, { customerId }, NOW);
  assert.ok((await addCartItem(t.db, { customerId }, publicId, quantity, { commerceEnabled: true, now: NOW })).ok);
  const r = await createOrderFromCart(t.db, { customerId, idempotencyKey: `lic-order-key-${n}`, billingAddress: ADDRESS, taxConfig: parseTaxConfig(ENABLED_ENV.TAX_RULES_JSON), commerceEnabled: true, now: NOW });
  assert.ok(r.ok);
  await t.sql(`UPDATE "Order" SET status='paid', "paymentStatus"='paid' WHERE id=$1`, [r.order.id]);
  return r.order;
}

// ---------- inventory ----------

test("the inventory starts empty; a stocked key is stored encrypted and fingerprinted, never in clear", async () => {
  const v = await createVariant(t.db, { key: "k" });
  assert.equal(await t.db.licenceInventory.count(), 0);
  assert.equal(await countAvailable(t.db, v.id, NOW), 0);
  const { id } = await stockLicenceKey(t.db, { variantId: v.id, plaintextKey: "TEST-KEY-PLAIN-1", acquisitionCostCents: 7_000, currency: "EUR" }, TEST_KEY);
  const row = await t.db.licenceInventory.findUniqueOrThrow({ where: { id } });
  assert.equal(JSON.stringify(row).includes("TEST-KEY-PLAIN-1"), false);
  assert.equal(decryptSecret(row.keyCiphertext, TEST_KEY), "TEST-KEY-PLAIN-1");
  assert.deepEqual([row.status, row.acquisitionCostCents, row.currency], ["available", 7_000, "EUR"]);
  assert.equal(await countAvailable(t.db, v.id, NOW), 1);
});

test("a key cannot be stocked twice (whitespace does not hide a duplicate); empty keys are refused", async () => {
  const v = await createVariant(t.db, { key: "k" });
  await stockLicenceKey(t.db, { variantId: v.id, plaintextKey: "TEST-DUP-KEY" }, TEST_KEY);
  await assert.rejects(stockLicenceKey(t.db, { variantId: v.id, plaintextKey: "  TEST-DUP-KEY\n" }, TEST_KEY), (e: unknown) => e instanceof LicenceError && e.code === "duplicate_key");
  await assert.rejects(stockLicenceKey(t.db, { variantId: v.id, plaintextKey: "  " }, TEST_KEY), (e: unknown) => e instanceof LicenceError && e.code === "empty_key");
  assert.equal(await t.db.licenceInventory.count(), 1);
});

// ---------- reservation ----------

test("reserve: available keys become reserved for the order item, oldest first; the rest stay available", async () => {
  const v = await createVariant(t.db, { key: "k" });
  const order = await paidOrder(v.publicId, 1);
  // Keys are stocked after the orders exist: an order created while keys are available reserves them at creation.
  await stock(v.id, 3);
  const item = order.items[0];
  const ids = await inTransaction(t.db, (tx) => reserveInTransaction(tx, [{ orderItemId: item.id, variantId: v.id, quantity: 2 }], NOW, 15 * MIN));
  assert.equal(ids.get(item.id)!.length, 2);
  assert.deepEqual(await statuses(), ["reserved", "reserved", "available"]);
  assert.equal(await countAvailable(t.db, v.id, NOW), 1);
  const held = await t.db.licenceInventory.findMany({ where: { status: "reserved" } });
  assert.ok(held.every((k) => k.reservedForOrderItemId === item.id && k.reservedUntil!.getTime() === NOW.getTime() + 15 * MIN));
});

test("reservation is all-or-nothing: a shortage on the second line rolls back the first", async () => {
  const a = await createVariant(t.db, { key: "a" });
  const b = await createVariant(t.db, { key: "b" });
  const order = await paidOrder(a.publicId, 1);
  // Keys are stocked after the orders exist: an order created while keys are available reserves them at creation.
  await stock(a.id, 2);
  await stock(b.id, 1);
  const item = order.items[0];
  await assert.rejects(inTransaction(t.db, (tx) => reserveInTransaction(tx, [{ orderItemId: item.id, variantId: a.id, quantity: 1 }, { orderItemId: item.id, variantId: b.id, quantity: 5 }], NOW, MIN)), (e: unknown) => e instanceof LicenceError && e.code === "insufficient_stock");
  assert.deepEqual(await statuses(), ["available", "available", "available"]);
});

test("expired reservations return to the pool and can be taken by another order; release frees one explicitly", async () => {
  const v = await createVariant(t.db, { key: "k" });
  const first = (await paidOrder(v.publicId, 1)).items[0];
  const second = (await paidOrder(v.publicId, 1)).items[0];
  // Keys are stocked after the orders exist: an order created while keys are available reserves them at creation.
  await stock(v.id, 1);
  await inTransaction(t.db, (tx) => reserveInTransaction(tx, [{ orderItemId: first.id, variantId: v.id, quantity: 1 }], NOW, MIN));
  const later = new Date(NOW.getTime() + 2 * MIN);
  assert.equal(await countAvailable(t.db, v.id, NOW), 0);
  assert.equal(await countAvailable(t.db, v.id, later), 1);
  await assert.rejects(inTransaction(t.db, (tx) => assignInTransaction(tx, first.id, later)), (e: unknown) => e instanceof LicenceError && e.code === "reservation_expired");
  await inTransaction(t.db, (tx) => reserveInTransaction(tx, [{ orderItemId: second.id, variantId: v.id, quantity: 1 }], later, MIN)); // takes the lapsed key
  assert.equal((await t.db.licenceInventory.findFirstOrThrow()).reservedForOrderItemId, second.id);
  assert.equal(await releaseExpiredReservations(t.db, new Date(later.getTime() + 2 * MIN)), 1);
  assert.deepEqual(await statuses(), ["available"]);
  await inTransaction(t.db, (tx) => reserveInTransaction(tx, [{ orderItemId: first.id, variantId: v.id, quantity: 1 }], later, MIN));
  assert.equal(await releaseReservation(t.db, first.id), 1);
  assert.deepEqual(await statuses(), ["available"]);
});

// ---------- assignment ----------

test("assign: reserved keys become assigned with one assignment each; assigning again is refused", async () => {
  const v = await createVariant(t.db, { key: "k" });
  const item = (await paidOrder(v.publicId, 2)).items[0];
  // Keys are stocked after the orders exist: an order created while keys are available reserves them at creation.
  await stock(v.id, 2);
  await inTransaction(t.db, async (tx) => {
    await reserveInTransaction(tx, [{ orderItemId: item.id, variantId: v.id, quantity: 2 }], NOW, MIN);
    await assignInTransaction(tx, item.id, NOW);
  });
  assert.deepEqual(await statuses(), ["assigned", "assigned"]);
  assert.equal(await t.db.licenceAssignment.count({ where: { orderItemId: item.id } }), 2);
  await assert.rejects(inTransaction(t.db, (tx) => assignInTransaction(tx, item.id, NOW)), (e: unknown) => e instanceof LicenceError && e.code === "already_assigned");
  await assert.rejects(inTransaction(t.db, (tx) => assignInTransaction(tx, "no-such-item", NOW)), (e: unknown) => e instanceof LicenceError && e.code === "no_reservation");
  assert.equal(await t.db.licenceAssignment.count(), 2);
});

test("duplicate assignment is impossible even if code tried: the database refuses a second assignment of one key", async () => {
  const v = await createVariant(t.db, { key: "k" });
  const o1 = (await paidOrder(v.publicId, 1)).items[0];
  const o2 = (await paidOrder(v.publicId, 1)).items[0];
  // Keys are stocked after the orders exist: an order created while keys are available reserves them at creation.
  await stock(v.id, 1);
  await inTransaction(t.db, async (tx) => {
    await reserveInTransaction(tx, [{ orderItemId: o1.id, variantId: v.id, quantity: 1 }], NOW, MIN);
    await assignInTransaction(tx, o1.id, NOW);
  });
  const key = await t.db.licenceInventory.findFirstOrThrow();
  // the same line again: the unique index refuses it
  await assert.rejects(t.db.licenceAssignment.create({ data: { orderItemId: o1.id, inventoryId: key.id } }), /Unique constraint/);
  // another line: refused too (the key is held for o1 only; the consistency trigger says so before the index is reached)
  await assert.rejects(t.db.licenceAssignment.create({ data: { orderItemId: o2.id, inventoryId: key.id } }), /held for|Unique constraint/);
  assert.equal(await t.db.licenceAssignment.count(), 1);
});

test("rollback: if a later line cannot be assigned, no reservation or assignment from earlier lines survives", async () => {
  const a = await createVariant(t.db, { key: "a" });
  const order = await paidOrder(a.publicId, 2);
  // Keys are stocked after the orders exist: an order created while keys are available reserves them at creation.
  await stock(a.id, 2);
  await t.sql(`CREATE FUNCTION fail_assign() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'simulated failure'; END $$ LANGUAGE plpgsql`);
  await t.sql(`CREATE TRIGGER fail_assign BEFORE INSERT ON "LicenceAssignment" FOR EACH ROW EXECUTE FUNCTION fail_assign()`);
  try {
    await assert.rejects(fulfilOrder(t.db, order.id, { id: "admin:t" }, NOW), /simulated failure/);
  } finally {
    await t.sql(`DROP TRIGGER fail_assign ON "LicenceAssignment"`);
    await t.sql(`DROP FUNCTION fail_assign()`);
  }
  assert.deepEqual(await statuses(), ["available", "available"]);
  assert.equal(await t.db.licenceAssignment.count(), 0);
  const o = (await getOrderById(t.db, order.id))!;
  assert.deepEqual([o.status, o.fulfilmentStatus], ["paid", "unfulfilled"]); // untouched
});

// ---------- concurrency ----------

test("two orders racing for the same single key: exactly one gets it, the other is told there is none", async () => {
  const v = await createVariant(t.db, { key: "k" });
  const a = await paidOrder(v.publicId, 1);
  const b = await paidOrder(v.publicId, 1);
  // Keys are stocked after the orders exist: an order created while keys are available reserves them at creation.
  await stock(v.id, 1);
  const [ra, rb] = await Promise.all([fulfilOrder(t.db, a.id, { id: "admin:1" }, NOW), fulfilOrder(t.db, b.id, { id: "admin:2" }, NOW)]);
  const outcomes = [ra, rb].map((r) => (r.ok ? "fulfilled" : r.code)).sort();
  assert.deepEqual(outcomes, ["fulfilled", "insufficient_stock"]);
  assert.equal(await t.db.licenceAssignment.count(), 1);
  assert.deepEqual(await statuses(), ["assigned"]);
});

test("many orders racing for a few keys: every key is assigned to exactly one order, none twice, none lost", async () => {
  const v = await createVariant(t.db, { key: "k" });
  const orders = await Promise.all(Array.from({ length: 6 }, () => paidOrder(v.publicId, 1)));
  // Keys are stocked after the orders exist: an order created while keys are available reserves them at creation.
  await stock(v.id, 4);
  const results = await Promise.all(orders.map((o, i) => fulfilOrder(t.db, o.id, { id: `admin:${i}` }, NOW)));
  assert.equal(results.filter((r) => r.ok).length, 4);
  assert.equal(results.filter((r) => !r.ok && r.code === "insufficient_stock").length, 2);
  const assignments = await t.db.licenceAssignment.findMany();
  assert.equal(assignments.length, 4);
  assert.equal(new Set(assignments.map((a) => a.inventoryId)).size, 4); // no key assigned twice
  assert.equal(new Set(assignments.map((a) => a.orderItemId)).size, 4); // one order item each
  assert.deepEqual(await statuses(), ["assigned", "assigned", "assigned", "assigned"]);
});

// ---------- fulfilment ----------

test("fulfil: a paid order gets one key per unit, fulfilment and the order become fulfilled, events are recorded; repeating changes nothing", async () => {
  const v = await createVariant(t.db, { key: "k" });
  await stock(v.id, 3);
  const order = await paidOrder(v.publicId, 2);
  const r = await fulfilOrder(t.db, order.id, { id: "admin:1" }, NOW);
  assert.ok(r.ok && !r.already);
  const o = (await getOrderById(t.db, order.id))!;
  assert.deepEqual([o.status, o.paymentStatus, o.fulfilmentStatus], ["fulfilled", "paid", "fulfilled"]);
  assert.deepEqual(o.events.map((e) => [e.from, e.to, e.actor]).slice(-2), [["paid", "processing", "admin:1"], ["processing", "fulfilled", "admin:1"]]);
  assert.deepEqual(await statuses(), ["assigned", "assigned", "available"]);
  const again = await fulfilOrder(t.db, order.id, { id: "admin:1" }, NOW);
  assert.ok(again.ok && again.already);
  assert.equal(await t.db.licenceAssignment.count(), 2);
  assert.equal((await getOrderById(t.db, order.id))!.events.length, o.events.length);
});

test("fulfil refuses unpaid orders and unknown orders; a shortage fails fulfilment visibly without inventing a key, and a restock lets a retry succeed", async () => {
  const v = await createVariant(t.db, { key: "k" });
  const order = await paidOrder(v.publicId, 2);
  assert.deepEqual(await fulfilOrder(t.db, "missing", { id: "a" }, NOW), { ok: false, code: "order_not_found" });
  await t.sql(`UPDATE "Order" SET status='pending', "paymentStatus"='unpaid' WHERE id=$1`, [order.id]);
  const unpaid = await fulfilOrder(t.db, order.id, { id: "a" }, NOW);
  assert.deepEqual(!unpaid.ok && unpaid.code, "order_not_ready");
  await t.sql(`UPDATE "Order" SET status='paid', "paymentStatus"='paid' WHERE id=$1`, [order.id]);

  await stock(v.id, 1); // one key for a two-unit order
  const short = await fulfilOrder(t.db, order.id, { id: "a" }, NOW);
  assert.deepEqual(!short.ok && short.code, "insufficient_stock");
  assert.equal(await t.db.licenceInventory.count(), 1); // nothing invented
  assert.deepEqual(await statuses(), ["available"]); // nothing taken
  const failed = (await getOrderById(t.db, order.id))!;
  assert.deepEqual([failed.status, failed.fulfilmentStatus], ["processing", "failed"]);

  await stock(v.id, 1, "TEST-RESTOCK");
  const retried = await fulfilOrder(t.db, order.id, { id: "a" }, NOW);
  assert.ok(retried.ok);
  assert.equal((await getOrderById(t.db, order.id))!.fulfilmentStatus, "fulfilled");
});

test("delivery, revocation and invalidation follow the licence state machine", async () => {
  const v = await createVariant(t.db, { key: "k" });
  await stock(v.id, 2);
  const order = await paidOrder(v.publicId, 1);
  await fulfilOrder(t.db, order.id, { id: "a" }, NOW);
  const item = order.items[0];
  assert.equal(await markDelivered(t.db, item.id, NOW), 1);
  const assignment = await t.db.licenceAssignment.findFirstOrThrow();
  assert.equal(assignment.deliveredAt?.getTime(), NOW.getTime());
  await assert.rejects(markDelivered(t.db, item.id, NOW), (e: unknown) => e instanceof LicenceError && e.code === "not_found"); // nothing left to deliver
  await revokeLicenceKey(t.db, assignment.inventoryId, NOW);
  assert.equal((await t.db.licenceInventory.findUniqueOrThrow({ where: { id: assignment.inventoryId } })).status, "revoked");
  assert.ok((await t.db.licenceAssignment.findFirstOrThrow()).revokedAt);
  await assert.rejects(revokeLicenceKey(t.db, assignment.inventoryId, NOW), /cannot go from "revoked"/);
  const spare = await t.db.licenceInventory.findFirstOrThrow({ where: { status: "available" } });
  await assert.rejects(revokeLicenceKey(t.db, spare.id, NOW), /cannot go from "available" to "revoked"/);
  await invalidateLicenceKey(t.db, spare.id);
  assert.equal(await countAvailable(t.db, v.id, NOW), 0);
  await assert.rejects(invalidateLicenceKey(t.db, "missing"), (e: unknown) => e instanceof LicenceError && e.code === "not_found");
});

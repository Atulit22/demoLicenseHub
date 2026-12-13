// Order -> licence fulfilment against real PostgreSQL, through the real route handlers (cart, order, payment webhook,
// customer licence list / reveal, administrator fulfilment and import). The payment provider is the in-process FAKE, which
// moves no money and is refused in production. Every key is an obviously synthetic string in a throw-away database.
//
// Covers Part 2: assignment per unit and per line, the last-key race, idempotent and concurrent fulfilment, out of stock,
// release on cancellation, rollback on a database failure, the fulfilment trail, and delivery of exactly the key shown.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { buildAdminApi } from "../admin/api";
import { createFakePaymentProvider } from "../commerce/providers/fake";
import { transitionStoredOrder } from "../repositories/orders";
import { inventoryOverview } from "../repositories/adminCommerce";
import { releaseExpiredReservations } from "../repositories/licences";
import { setLogSink } from "../logger";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, CONSENT, createCustomer, createVariant, ENABLED_ENV, NOW, SITE, staffChoice, staffFulfil, testDeps } from "../testing/fixtures";
import { buildHandlers } from "./handlers";

const fake = createFakePaymentProvider({ webhookSecret: ENABLED_ENV.PAYMENT_WEBHOOK_SECRET });
let t: TestDatabase;
const logs: string[] = [];

before(async () => {
  t = await startTestDatabase();
  setLogSink((line) => logs.push(line));
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  await t.sql(`DROP TRIGGER IF EXISTS test_fail_assign ON "LicenceAssignment"`);
  await t.reset();
  logs.length = 0;
  await t.db.adminUser.create({ data: { id: "test-admin", email: "root@example.test", name: "Test Root", role: "super_admin", status: "active", passwordHash: "x" } });
});

// ---------- helpers ----------

const admin = () => buildAdminApi(testDeps(t.db, { session: { kind: "admin", id: "test-admin", role: "super_admin" } }) as never);
const shop = () => buildHandlers(testDeps(t.db, {}));
const ctx = (params: Record<string, string>) => ({ params: Promise.resolve(params) });
const json = async (r: Response) => (await r.json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function req(method: string, path: string, o: { body?: unknown; as?: string; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { origin: SITE, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.as ? { "x-test-session": o.as } : {}), ...o.headers };
  return new Request(`${SITE}${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
}

/** Keys go in the way an administrator does it: the real import endpoint. */
async function importKeys(sku: string, keys: string[]) {
  const csv = ["product,license_key,region", ...keys.map((k) => `${sku},${k},`)].join("\n");
  const res = await admin().licenceImport(req("POST", "/api/admin/licences/import", { body: { mode: "commit", format: "csv", content: csv } }));
  assert.equal(res.status, 201, JSON.stringify(await res.clone().json()));
}

const keysOf = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}-KEY-${String(i + 1).padStart(4, "0")}`);

async function buyer(email: string) {
  const id = await createCustomer(t.db, email);
  return { id, as: `customer:${id}` };
}

/** Cart -> order through the real handlers: `lines` are [publicId, quantity]. */
async function placeOrder(who: { as: string }, lines: [string, number][], key: string): Promise<Response> {
  const h = shop();
  await h.cartCreate(req("POST", "/api/cart", { as: who.as, body: {} }));
  for (const [variantId, quantity] of lines) {
    const add = await h.cartItemsPost(req("POST", "/api/cart/items", { as: who.as, body: { variantId, quantity } }));
    if (![200, 201].includes(add.status)) return add;
  }
  return h.ordersPost(req("POST", "/api/orders", { as: who.as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: { "idempotency-key": key } }));
}

async function pay(who: { as: string }, orderId: string, key: string) {
  const res = await shop().paymentsPost(req("POST", "/api/payments", { as: who.as, body: { orderId }, headers: { "idempotency-key": key } }));
  assert.equal(res.status, 201, JSON.stringify(await res.clone().json()));
  const payment = await t.db.payment.findFirstOrThrow({ where: { orderId }, orderBy: { createdAt: "desc" } });
  const signed = fake.signEvent({ type: "payment.paid", providerPaymentId: payment.providerPaymentId!, amountCents: payment.amountCents, currency: payment.currency });
  return shop().webhook(new Request(`${SITE}/api/payments/webhook/fake`, { method: "POST", headers: signed.headers, body: signed.rawBody }), ctx({ provider: "fake" }));
}

/** An order that is already paid, created while no key was available, so keys can be stocked afterwards (state set directly). */
async function paidOrderBeforeStock(who: { as: string }, lines: [string, number][], key: string) {
  // With no keys at all an order is refused; reserve by stocking one throw-away state: create with stock, then free the keys.
  const res = await placeOrder(who, lines, key);
  assert.equal(res.status, 201, JSON.stringify(await res.clone().json()));
  const orderId = (await json(res)).order.id as string;
  await t.sql(`UPDATE "LicenceInventory" SET status='available', "reservedUntil"=NULL, "reservedForOrderItemId"=NULL WHERE status='reserved'`);
  await t.sql(`UPDATE "Order" SET status='paid', "paymentStatus"='paid' WHERE id=$1`, [orderId]);
  return orderId;
}

/** The administrator's approval: staff explicitly select the keys (staffChoice models a person picking from stock) and POST them. */
const fulfilWith = (orderId: string, keys: Record<string, string[]>, as = "admin:test-admin") => shop().fulfilmentPost(req("POST", "/api/fulfilment", { as, body: { orderId, keys } }));
const fulfil = async (orderId: string, as = "admin:test-admin") => fulfilWith(orderId, await staffChoice(t.db, orderId), as);
const overview = async () => (await inventoryOverview(t.db, {}, { page: 1, pageSize: 50 })).items;
const counts = async (variantId: string) => {
  const row = (await overview()).find((r) => r.variantId === variantId)!;
  return { available: row.available, reserved: row.reserved, sold: row.assigned, total: row.total };
};
const eventTypes = async (orderId: string) => (await t.db.fulfilmentEvent.findMany({ where: { orderId } })).map((e) => e.type).sort();

// =============================== end to end ===============================

test("import 5 keys -> order -> pay -> fulfil -> customer sees and reveals the licence -> admin sees sold = 1", async () => {
  const v = await createVariant(t.db, { key: "e2e", sku: "E2E-SKU" });
  const KEYS = keysOf("E2E", 5);
  await importKeys("E2E-SKU", KEYS);
  assert.deepEqual(await counts(v.id), { available: 5, reserved: 0, sold: 0, total: 5 });

  const me = await buyer("e2e@example.test");
  const placed = await placeOrder(me, [[v.publicId, 1]], "order-key-e2e-1");
  assert.equal(placed.status, 201, JSON.stringify(await placed.clone().json()));
  const orderId = (await json(placed)).order.id as string;
  assert.deepEqual(await counts(v.id), { available: 4, reserved: 1, sold: 0, total: 5 }, "the key is held while the customer pays");

  const hook = await pay(me, orderId, "pay-key-e2e-1");
  assert.equal(hook.status, 200);
  assert.deepEqual(await counts(v.id), { available: 4, reserved: 1, sold: 0, total: 5 }, "paid: the key stays held, nothing is sold until staff approve");
  assert.equal(await t.db.licenceAssignment.count(), 0);
  assert.equal((await fulfil(orderId, "none")).status, 401);
  assert.equal((await fulfil(orderId)).status, 200, "staff select the key and approve");
  assert.deepEqual(await counts(v.id), { available: 4, reserved: 0, sold: 1, total: 5 }, "approved: one key sold, inventory down by one");
  const order = await t.db.order.findUniqueOrThrow({ where: { id: orderId } });
  assert.deepEqual([order.status, order.paymentStatus, order.fulfilmentStatus], ["fulfilled", "paid", "fulfilled"]);

  // The customer opens the order: the list names the licence but never carries a key.
  const list = await shop().licencesGet(req("GET", `/api/orders/${orderId}/licences`, { as: me.as }), ctx({ id: orderId }));
  const listText = await list.text();
  assert.equal(KEYS.some((k) => listText.includes(k)), false);
  const licence = JSON.parse(listText).items[0].licences[0] as { id: string; status: string };
  assert.equal(licence.status, "assigned");

  // ... and asks to see it.
  const reveal = await shop().licenceReveal(req("POST", `/api/orders/${orderId}/licences/${licence.id}/reveal`, { as: me.as, body: {} }), ctx({ id: orderId, assignmentId: licence.id }));
  assert.equal(reveal.status, 200);
  const shown = (await json(reveal)).licenceKey as string;
  assert.ok(KEYS.includes(shown));
  // the key shown is the one assigned to this order, not just any key
  const assigned = await t.db.licenceAssignment.findUniqueOrThrow({ where: { id: licence.id }, include: { inventory: true, orderItem: true } });
  assert.equal(assigned.orderItem.orderId, orderId);
  assert.equal(assigned.inventory.status, "delivered");

  // The administrator's stock screen: sold = 1, available 4, total 5.
  assert.deepEqual(await counts(v.id), { available: 4, reserved: 0, sold: 1, total: 5 });

  // The trail, with no key in it.
  assert.deepEqual(await eventTypes(orderId), ["licence_assigned", "licence_delivered", "licence_reserved", "licence_reserved", "order_fulfilled"]);
  assert.equal(KEYS.some((k) => JSON.stringify(logs).includes(k)), false, "no key in the application logs");
  const trail = JSON.stringify(await t.db.fulfilmentEvent.findMany());
  assert.equal(KEYS.some((k) => trail.includes(k)) || trail.includes(shown), false, "no key, and no ciphertext, in the fulfilment trail");
});

// =============================== the last key ===============================

test("last key (two paid orders, one key selected twice): exactly one fulfilment, one refused approval, no duplicate assignment", async () => {
  const v = await createVariant(t.db, { key: "last2", sku: "LAST2-SKU" });
  const a = await buyer("a2@example.test");
  const b = await buyer("b2@example.test");
  await importKeys("LAST2-SKU", keysOf("LAST2", 2));
  const oa = await paidOrderBeforeStock(a, [[v.publicId, 1]], "order-key-last2-a");
  const ob = await paidOrderBeforeStock(b, [[v.publicId, 1]], "order-key-last2-b");
  // two paid orders, but only one key survives
  const spare = await t.db.licenceInventory.findFirstOrThrow({ where: { variantId: v.id }, orderBy: { createdAt: "desc" } });
  await t.db.licenceInventory.delete({ where: { id: spare.id } });
  assert.deepEqual(await counts(v.id), { available: 1, reserved: 0, sold: 0, total: 1 });

  // Both approvals select the one remaining key at the same moment: the key is locked, one approval wins, the other is refused untouched.
  const only = (await t.db.licenceInventory.findFirstOrThrow({ where: { variantId: v.id } })).id;
  const pick = async (o: string) => Object.fromEntries((await t.db.orderItem.findMany({ where: { orderId: o } })).map((i) => [i.id, [only]]));
  const results = await Promise.all([fulfilWith(oa, await pick(oa)), fulfilWith(ob, await pick(ob))]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 422]);
  const loser = results.find((r) => r.status === 422)!;
  assert.equal((await json(loser)).error.code, "invalid_choice");
  assert.deepEqual(await counts(v.id), { available: 0, reserved: 0, sold: 1, total: 1 });
  const assignments = await t.db.licenceAssignment.findMany();
  assert.equal(assignments.length, 1);

  const orders = await t.db.order.findMany({ where: { id: { in: [oa, ob] } } });
  const won = orders.filter((o) => o.fulfilmentStatus === "fulfilled");
  const lost = orders.filter((o) => o.fulfilmentStatus !== "fulfilled");
  assert.equal(won.length, 1);
  assert.equal(lost.length, 1);
  assert.equal(lost[0].status, "paid", "the other order stays paid-for and waiting for staff, not fulfilled and not cancelled");
  assert.ok((await eventTypes(won[0].id)).includes("order_fulfilled"));

  // a restock lets staff approve the other order with a DIFFERENT key
  await importKeys("LAST2-SKU", keysOf("LAST2-RESTOCK", 1));
  const retry = await fulfil(lost[0].id);
  assert.equal(retry.status, 200);
  const all = await t.db.licenceAssignment.findMany();
  assert.equal(new Set(all.map((x) => x.inventoryId)).size, 2);
  assert.deepEqual(await counts(v.id), { available: 0, reserved: 0, sold: 2, total: 2 });
});

test("two keys, two simultaneous fulfilments -> two different keys, one each", async () => {
  const v = await createVariant(t.db, { key: "two", sku: "TWO-SKU" });
  const a = await buyer("a3@example.test");
  const b = await buyer("b3@example.test");
  await importKeys("TWO-SKU", keysOf("TWO", 4));
  const oa = await paidOrderBeforeStock(a, [[v.publicId, 1]], "order-key-two-a");
  const ob = await paidOrderBeforeStock(b, [[v.publicId, 1]], "order-key-two-b");
  const extra = await t.db.licenceInventory.findMany({ where: { variantId: v.id }, orderBy: { createdAt: "desc" }, take: 2 });
  await t.db.licenceInventory.deleteMany({ where: { id: { in: extra.map((k) => k.id) } } });
  assert.equal((await counts(v.id)).available, 2);

  const ca = await staffChoice(t.db, oa);
  const cb = await staffChoice(t.db, ob, NOW, Object.values(ca).flat()); // staff pick different keys
  const results = await Promise.all([fulfilWith(oa, ca), fulfilWith(ob, cb)]);
  assert.deepEqual(results.map((r) => r.status), [200, 200]);
  const assignments = await t.db.licenceAssignment.findMany({ include: { orderItem: true } });
  assert.equal(assignments.length, 2);
  assert.equal(new Set(assignments.map((x) => x.inventoryId)).size, 2, "two different licences");
  assert.deepEqual(assignments.map((x) => x.orderItem.orderId).sort(), [oa, ob].sort());
  assert.deepEqual(await counts(v.id), { available: 0, reserved: 0, sold: 2, total: 2 });
});

test("many simultaneous purchases (orders, not fulfilments) of a few keys: no key is held twice", async () => {
  const v = await createVariant(t.db, { key: "many", sku: "MANY-SKU" });
  await importKeys("MANY-SKU", keysOf("MANY", 3));
  const people = await Promise.all(Array.from({ length: 6 }, (_, i) => buyer(`many${i}@example.test`)));
  const results = await Promise.all(people.map((p, i) => placeOrder(p, [[v.publicId, 1]], `order-key-many-${i}`)));
  const created = results.filter((r) => r.status === 201).length;
  assert.equal(created, 3, "exactly as many orders as keys");
  const held = await t.db.licenceInventory.findMany({ where: { status: "reserved" } });
  assert.equal(new Set(held.map((k) => k.reservedForOrderItemId)).size, 3, "each key is held for a different order item");
  assert.equal(await t.db.order.count(), 3, "refused orders leave nothing behind");
});

// =============================== quantity and several lines ===============================

test("quantity 3 -> three different keys on that order line; two products -> each line gets its own product's keys", async () => {
  const win = await createVariant(t.db, { key: "qwin", sku: "QWIN-SKU", name: "Windows" });
  const off = await createVariant(t.db, { key: "qoff", sku: "QOFF-SKU", name: "Office" });
  await importKeys("QWIN-SKU", keysOf("QWIN", 4));
  await importKeys("QOFF-SKU", keysOf("QOFF", 2));
  const me = await buyer("qty@example.test");
  const placed = await placeOrder(me, [[win.publicId, 3], [off.publicId, 1]], "order-key-qty-1");
  assert.equal(placed.status, 201, JSON.stringify(await placed.clone().json()));
  const orderId = (await json(placed)).order.id as string;
  assert.equal((await pay(me, orderId, "pay-key-qty-1")).status, 200);
  assert.equal((await fulfil(orderId)).status, 200);

  const items = await t.db.orderItem.findMany({ where: { orderId }, include: { assignments: { include: { inventory: true } } } });
  assert.equal(items.length, 2);
  const byProduct = new Map(items.map((i) => [i.variantId, i]));
  const winItem = byProduct.get(win.id)!;
  const offItem = byProduct.get(off.id)!;
  assert.equal(winItem.assignments.length, 3);
  assert.equal(offItem.assignments.length, 1);
  assert.ok(winItem.assignments.every((a) => a.inventory.variantId === win.id));
  assert.ok(offItem.assignments.every((a) => a.inventory.variantId === off.id));
  const all = [...winItem.assignments, ...offItem.assignments].map((a) => a.inventoryId);
  assert.equal(new Set(all).size, 4, "never the same licence twice");
  assert.deepEqual(await counts(win.id), { available: 1, reserved: 0, sold: 3, total: 4 });
  assert.deepEqual(await counts(off.id), { available: 1, reserved: 0, sold: 1, total: 2 });

  // The customer's list groups the licences by line.
  const list = await json(await shop().licencesGet(req("GET", `/api/orders/${orderId}/licences`, { as: me.as }), ctx({ id: orderId })));
  assert.deepEqual(list.items.map((i: { licences: unknown[] }) => i.licences.length).sort(), [1, 3]);
});

test("revealing one key of a three-unit line marks only that key delivered", async () => {
  const v = await createVariant(t.db, { key: "part", sku: "PART-SKU" });
  await importKeys("PART-SKU", keysOf("PART", 3));
  const me = await buyer("part@example.test");
  const orderId = (await json(await placeOrder(me, [[v.publicId, 3]], "order-key-part-1"))).order.id as string;
  assert.equal((await pay(me, orderId, "pay-key-part-1")).status, 200);
  assert.equal((await fulfil(orderId)).status, 200);
  const list = await json(await shop().licencesGet(req("GET", `/api/orders/${orderId}/licences`, { as: me.as }), ctx({ id: orderId })));
  const [first] = list.items[0].licences as { id: string }[];
  const res = await shop().licenceReveal(req("POST", `/api/orders/${orderId}/licences/${first.id}/reveal`, { as: me.as, body: {} }), ctx({ id: orderId, assignmentId: first.id }));
  assert.equal(res.status, 200);
  const statuses = (await t.db.licenceInventory.findMany({ select: { status: true } })).map((k) => k.status).sort();
  assert.deepEqual(statuses, ["assigned", "assigned", "delivered"]);
  // showing the same key again changes nothing and records no second delivery
  assert.equal((await shop().licenceReveal(req("POST", `/api/orders/${orderId}/licences/${first.id}/reveal`, { as: me.as, body: {} }), ctx({ id: orderId, assignmentId: first.id }))).status, 200);
  assert.equal(await t.db.fulfilmentEvent.count({ where: { type: "licence_delivered" } }), 1);
});

// =============================== idempotency ===============================

test("fulfilling the same order again, even simultaneously, assigns nothing more and records one fulfilment", async () => {
  const v = await createVariant(t.db, { key: "idem", sku: "IDEM-SKU" });
  await importKeys("IDEM-SKU", keysOf("IDEM", 5));
  const me = await buyer("idem@example.test");
  const orderId = (await json(await placeOrder(me, [[v.publicId, 2]], "order-key-idem-1"))).order.id as string;
  await t.sql(`UPDATE "Order" SET status='paid', "paymentStatus"='paid' WHERE id=$1`, [orderId]);

  const results = await Promise.all([fulfil(orderId), fulfil(orderId), fulfil(orderId)]);
  assert.deepEqual(results.map((r) => r.status), [200, 200, 200]);
  const bodies = await Promise.all(results.map(json));
  assert.equal(bodies.filter((b) => b.already === false).length, 1, "exactly one request did the work");
  assert.equal(await t.db.licenceAssignment.count(), 2, "two units, two keys, however many requests");
  assert.equal(await t.db.fulfilmentEvent.count({ where: { orderId, type: "order_fulfilled" } }), 1);
  assert.deepEqual(await counts(v.id), { available: 3, reserved: 0, sold: 2, total: 5 });

  // and later, once more
  const later = await json(await fulfil(orderId));
  assert.equal(later.already, true);
  assert.equal(await t.db.licenceAssignment.count(), 2);
});

test("the payment webhook delivered twice delivers nothing; staff approve once", async () => {
  const v = await createVariant(t.db, { key: "hook", sku: "HOOK-SKU" });
  await importKeys("HOOK-SKU", keysOf("HOOK", 3));
  const me = await buyer("hook@example.test");
  const orderId = (await json(await placeOrder(me, [[v.publicId, 1]], "order-key-hook-1"))).order.id as string;
  assert.equal((await pay(me, orderId, "pay-key-hook-1")).status, 200);
  const payment = await t.db.payment.findFirstOrThrow({ where: { orderId } });
  const signed = fake.signEvent({ type: "payment.paid", providerPaymentId: payment.providerPaymentId!, amountCents: payment.amountCents, currency: payment.currency });
  const again = await shop().webhook(new Request(`${SITE}/api/payments/webhook/fake`, { method: "POST", headers: signed.headers, body: signed.rawBody }), ctx({ provider: "fake" }));
  assert.equal(again.status, 200);
  assert.equal(await t.db.licenceAssignment.count(), 0, "payment, delivered twice, still assigns nothing");
  assert.equal((await fulfil(orderId)).status, 200);
  assert.equal(await t.db.licenceAssignment.count(), 1);
  assert.equal(await t.db.fulfilmentEvent.count({ where: { orderId, type: "order_fulfilled" } }), 1);
});

// =============================== failure handling ===============================

test("an unpaid order is not fulfilled and holds no sale; a cancelled order gives its keys back and says so", async () => {
  const v = await createVariant(t.db, { key: "cancel", sku: "CANCEL-SKU" });
  await importKeys("CANCEL-SKU", keysOf("CANCEL", 2));
  const me = await buyer("cancel@example.test");
  const orderId = (await json(await placeOrder(me, [[v.publicId, 2]], "order-key-cancel-1"))).order.id as string;
  assert.deepEqual(await counts(v.id), { available: 0, reserved: 2, sold: 0, total: 2 });

  const early = await fulfil(orderId);
  assert.equal(early.status, 409, "an order that has not been paid cannot be fulfilled");
  assert.equal(await t.db.licenceAssignment.count(), 0);

  await transitionStoredOrder(t.db, orderId, "cancelled", { id: `customer:${me.id}` }, "customer cancelled", NOW);
  assert.deepEqual(await counts(v.id), { available: 2, reserved: 0, sold: 0, total: 2 });
  const released = await t.db.fulfilmentEvent.findMany({ where: { orderId, type: "reservation_released" } });
  assert.equal(released.length, 1);
  assert.deepEqual([(released[0].detail as { quantity: number }).quantity, (released[0].detail as { reason: string }).reason], [2, "order cancelled"]);
});

test("a lapsed hold is swept back to the pool with a release event", async () => {
  const v = await createVariant(t.db, { key: "lapse", sku: "LAPSE-SKU" });
  await importKeys("LAPSE-SKU", keysOf("LAPSE", 1));
  const me = await buyer("lapse@example.test");
  const orderId = (await json(await placeOrder(me, [[v.publicId, 1]], "order-key-lapse-1"))).order.id as string;
  assert.equal(await releaseExpiredReservations(t.db, NOW), 0, "a live hold is untouched");
  assert.equal(await releaseExpiredReservations(t.db, new Date(NOW.getTime() + 16 * 60_000)), 1);
  assert.deepEqual(await counts(v.id), { available: 1, reserved: 0, sold: 0, total: 1 });
  assert.equal(await t.db.fulfilmentEvent.count({ where: { orderId, type: "reservation_released" } }), 1);
});

test("a database failure while assigning rolls the whole fulfilment back; the retry then succeeds", async () => {
  const v = await createVariant(t.db, { key: "dbfail", sku: "DBFAIL-SKU" });
  await importKeys("DBFAIL-SKU", keysOf("DBFAIL", 2));
  const me = await buyer("dbfail@example.test");
  const orderId = (await json(await placeOrder(me, [[v.publicId, 2]], "order-key-dbfail-1"))).order.id as string;
  await t.sql(`UPDATE "Order" SET status='paid', "paymentStatus"='paid' WHERE id=$1`, [orderId]);
  const before = await t.db.fulfilmentEvent.count();

  await t.sql(`CREATE OR REPLACE FUNCTION test_fail_assign() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'simulated database failure'; END; $$ LANGUAGE plpgsql`);
  await t.sql(`CREATE TRIGGER test_fail_assign BEFORE INSERT ON "LicenceAssignment" FOR EACH ROW EXECUTE FUNCTION test_fail_assign()`);
  await assert.rejects(staffFulfil(t.db, orderId));
  const order = await t.db.order.findUniqueOrThrow({ where: { id: orderId } });
  assert.deepEqual([order.status, order.fulfilmentStatus], ["paid", "unfulfilled"], "the order is exactly as it was");
  assert.equal(await t.db.licenceAssignment.count(), 0);
  assert.deepEqual(await counts(v.id), { available: 0, reserved: 2, sold: 0, total: 2 }, "the keys are still held by this order, not sold, not lost");
  assert.equal(await t.db.fulfilmentEvent.count(), before, "no fulfilment event survives a rolled-back fulfilment");
  const viaApi = await fulfil(orderId);
  assert.ok(viaApi.status >= 500, `status ${viaApi.status}`);
  assert.equal(/simulated|INSERT|SELECT/i.test(await viaApi.text()), false, "no SQL in the error response");

  await t.sql(`DROP TRIGGER test_fail_assign ON "LicenceAssignment"`);
  assert.equal((await fulfil(orderId)).status, 200);
  assert.deepEqual(await counts(v.id), { available: 0, reserved: 0, sold: 2, total: 2 });
});

// =============================== access and trail integrity ===============================

test("only the buyer can list or reveal an order's licences; another customer or nobody gets nothing", async () => {
  const v = await createVariant(t.db, { key: "authz", sku: "AUTHZ-SKU" });
  const KEYS = keysOf("AUTHZ", 2);
  await importKeys("AUTHZ-SKU", KEYS);
  const owner = await buyer("owner@example.test");
  const other = await buyer("other@example.test");
  const orderId = (await json(await placeOrder(owner, [[v.publicId, 1]], "order-key-authz-1"))).order.id as string;
  assert.equal((await pay(owner, orderId, "pay-key-authz-1")).status, 200);
  assert.equal((await fulfil(orderId)).status, 200);
  const assignment = await t.db.licenceAssignment.findFirstOrThrow();

  const as = (who: string) => ({ as: who });
  for (const [who, expected] of [[other.as, 404], ["none", 401]] as const) {
    const list = await shop().licencesGet(req("GET", `/api/orders/${orderId}/licences`, as(who)), ctx({ id: orderId }));
    assert.equal(list.status, expected, `list as ${who}`);
    const reveal = await shop().licenceReveal(req("POST", `/api/orders/${orderId}/licences/${assignment.id}/reveal`, { ...as(who), body: {} }), ctx({ id: orderId, assignmentId: assignment.id }));
    assert.equal(reveal.status, expected, `reveal as ${who}`);
    assert.equal(KEYS.some((k) => JSON.stringify(logs).includes(k)), false);
  }
  // a customer cannot trigger fulfilment; only an administrator can
  assert.equal((await fulfil(orderId, other.as)).status, 403);
  assert.equal((await fulfil(orderId, "none")).status, 401);
});

test("the fulfilment trail is append-only", async () => {
  const v = await createVariant(t.db, { key: "trail", sku: "TRAIL-SKU" });
  await importKeys("TRAIL-SKU", keysOf("TRAIL", 1));
  const me = await buyer("trail@example.test");
  await placeOrder(me, [[v.publicId, 1]], "order-key-trail-1");
  assert.ok((await t.db.fulfilmentEvent.count()) > 0);
  await assert.rejects(t.sql(`UPDATE "FulfilmentEvent" SET actor='x'`), /append-only/);
  await assert.rejects(t.sql(`DELETE FROM "FulfilmentEvent"`), /append-only/);
});

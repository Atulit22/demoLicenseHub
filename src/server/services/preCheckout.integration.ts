// Pre-checkout verification: reproduce-then-fix probes for the reservation clock, stock agreement across every screen,
// database-level lifecycle rules, failure injection, object-level authorisation, the payment boundary and import safety.
// Real PostgreSQL, real handlers, fake payment provider, synthetic keys.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { buildAdminApi } from "../admin/api";
import { createFakePaymentProvider } from "../commerce/providers/fake";
import { dashboardCounts, inventoryAlerts, inventoryOverview } from "../repositories/adminCommerce";
import { releaseExpiredReservations, releaseReservation } from "../repositories/licences";
import { getVariantsByIds } from "../repositories/products";
import { transitionStoredOrder } from "../repositories/orders";
import { setLogSink } from "../logger";
import { inventoryViolations } from "../testing/invariants";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, CONSENT, createCustomer, createVariant, customerSession, ENABLED_ENV, NOW, SITE, staffFulfil, testDeps, staffChoice } from "../testing/fixtures";
import { xlsx } from "../testing/xlsxBuilder";
import { buildHandlers } from "./handlers";

const fake = createFakePaymentProvider({ webhookSecret: ENABLED_ENV.PAYMENT_WEBHOOK_SECRET });
let t: TestDatabase;
const logs: string[] = [];
const MIN = 60_000;
const at = (minutes: number) => new Date(NOW.getTime() + minutes * MIN);

const TRIGGERS = ["test_fail_reserved", "test_fail_released", "test_fail_fulfilled", "test_fail_audit"];
before(async () => {
  t = await startTestDatabase();
  setLogSink((line) => logs.push(line));
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  await t.sql(`DROP TRIGGER IF EXISTS test_fail_reserved ON "FulfilmentEvent"`);
  await t.sql(`DROP TRIGGER IF EXISTS test_fail_released ON "FulfilmentEvent"`);
  await t.sql(`DROP TRIGGER IF EXISTS test_fail_fulfilled ON "FulfilmentEvent"`);
  await t.sql(`DROP TRIGGER IF EXISTS test_fail_audit ON "AdminAuditLog"`);
  await t.sql(`ALTER TABLE "LicenceInventory" DROP CONSTRAINT IF EXISTS test_always_fails`);
  await t.reset();
  logs.length = 0;
  await t.db.adminUser.create({ data: { id: "test-admin", email: "root@example.test", name: "Test Root", role: "super_admin", status: "active", passwordHash: "x" } });
});
void TRIGGERS;

// ---------- helpers ----------

const admin = (now: Date = NOW, role: "admin" | "super_admin" = "super_admin") => buildAdminApi(testDeps(t.db, { now, session: { kind: "admin", id: "test-admin", role } }) as never);
const shopAt = (now: Date = NOW) => buildHandlers(testDeps(t.db, { now }));
const ctx = (params: Record<string, string>) => ({ params: Promise.resolve(params) });
const json = async (r: Response) => (await r.json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function req(method: string, path: string, o: { body?: unknown; as?: string; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { origin: SITE, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.as ? { "x-test-session": o.as } : {}), ...o.headers };
  return new Request(`${SITE}${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
}
async function importKeys(sku: string, keys: string[]) {
  const csv = ["product,license_key,region", ...keys.map((k) => `${sku},${k},`)].join("\n");
  const res = await admin().licenceImport(req("POST", "/api/admin/licences/import", { body: { mode: "commit", format: "csv", content: csv } }));
  assert.equal(res.status, 201, JSON.stringify(await res.clone().json()));
}
const keysOf = (p: string, n: number) => Array.from({ length: n }, (_, i) => `${p}-KEY-${String(i + 1).padStart(4, "0")}`);
async function buyer(email: string) {
  const id = await createCustomer(t.db, email);
  return { id, as: `customer:${id}` };
}
async function placeOrder(who: { as: string }, lines: [string, number][], key: string, now: Date = NOW) {
  const h = shopAt(now);
  await h.cartCreate(req("POST", "/api/cart", { as: who.as, body: {} }));
  for (const [variantId, quantity] of lines) {
    const add = await h.cartItemsPost(req("POST", "/api/cart/items", { as: who.as, body: { variantId, quantity } }));
    if (![200, 201].includes(add.status)) return add;
  }
  return h.ordersPost(req("POST", "/api/orders", { as: who.as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: { "idempotency-key": key } }));
}
async function startPay(who: { as: string }, orderId: string, key: string, now: Date = NOW) {
  const res = await shopAt(now).paymentsPost(req("POST", "/api/payments", { as: who.as, body: { orderId }, headers: { "idempotency-key": key } }));
  assert.equal(res.status, 201, JSON.stringify(await res.clone().json()));
  return t.db.payment.findFirstOrThrow({ where: { orderId }, orderBy: { createdAt: "desc" } });
}
function hook(type: "payment.paid" | "payment.failed", p: { providerPaymentId: string | null; amountCents: number; currency: string }, now: Date = NOW) {
  const signed = fake.signEvent({ type, providerPaymentId: p.providerPaymentId!, amountCents: p.amountCents, currency: p.currency, ...(type === "payment.failed" ? { failureCode: "card_declined" } : {}) });
  return shopAt(now).webhook(new Request(`${SITE}/api/payments/webhook/fake`, { method: "POST", headers: signed.headers, body: signed.rawBody }), ctx({ provider: "fake" }));
}
const noViolations = async (label: string) => assert.deepEqual(await inventoryViolations(t), [], `invariants after: ${label}`);
/** Staff review the paid order, explicitly select its key(s) and approve: payment alone never delivers. */
const approve = async (orderId: string, now: Date = NOW) => assert.equal((await staffFulfil(t.db, orderId, { now })).ok, true);
const orderIdOf = async (res: Response) => (await json(res)).order.id as string;

// =============================== 1. expired reservations ===============================

test("A reserves, the hold lapses, B buys the same key, A pays late: B keeps the key, A's fulfilment fails visibly and is retryable", async () => {
  const v = await createVariant(t.db, { key: "exp", sku: "EXP-SKU" });
  await importKeys("EXP-SKU", keysOf("EXP", 1));
  const a = await buyer("exp-a@example.test");
  const b = await buyer("exp-b@example.test");

  const placedA = await placeOrder(a, [[v.publicId, 1]], "order-key-exp-a", at(0));
  assert.equal(placedA.status, 201);
  const oa = await orderIdOf(placedA);
  const itemA = await t.db.orderItem.findFirstOrThrow({ where: { orderId: oa } });
  assert.equal((await t.db.licenceInventory.findFirstOrThrow()).reservedForOrderItemId, itemA.id);

  // while the hold is live nobody else can buy it
  const early = await placeOrder(b, [[v.publicId, 1]], "order-key-exp-b0", at(5));
  assert.notEqual(early.status, 201);

  // A starts paying inside the hold. That extends the hold to 30 minutes (+ the 3-minute checkout margin) from then, so at minute 16 B
  // still cannot buy the key, nor at minute 42.
  const payA = await startPay(a, oa, "pay-key-exp-a", at(10));
  assert.notEqual((await placeOrder(b, [[v.publicId, 1]], "order-key-exp-b1", at(16))).status, 201, "a hold extended for payment is not sellable");
  assert.notEqual((await placeOrder(b, [[v.publicId, 1]], "order-key-exp-b2", at(42))).status, 201, "the margin is part of the hold");

  // A takes longer than the payment window (minute 43): the hold has now lapsed, and B can buy the very same key
  const placedB = await placeOrder(b, [[v.publicId, 1]], "order-key-exp-b", at(44));
  assert.equal(placedB.status, 201, JSON.stringify(await placedB.clone().json()));
  const ob = await orderIdOf(placedB);
  const itemB = await t.db.orderItem.findFirstOrThrow({ where: { orderId: ob } });
  const key = await t.db.licenceInventory.findFirstOrThrow();
  assert.equal(key.reservedForOrderItemId, itemB.id, "the key now belongs to B's order line, never to both");
  await noViolations("B took the lapsed key");

  // A pays late (the payment was started inside the hold, but the confirmation arrives after the payment window)
  assert.equal((await hook("payment.paid", payA, at(45))).status, 200);
  const orderA = await t.db.order.findUniqueOrThrow({ where: { id: oa } });
  assert.deepEqual([orderA.paymentStatus, orderA.fulfilmentStatus], ["paid", "unfulfilled"], "A's money is recorded; A waits for staff, who cannot select B's key");
  assert.equal((await staffFulfil(t.db, oa, { now: at(45) })).ok, false);
  assert.equal(await t.db.licenceAssignment.count(), 0, "A did not steal B's key");
  assert.equal((await t.db.licenceInventory.findFirstOrThrow()).reservedForOrderItemId, itemB.id);

  // B pays and receives it
  assert.equal((await hook("payment.paid", await startPay(b, ob, "pay-key-exp-b", at(46)), at(46))).status, 200);
  await approve(ob, at(46));
  const sold = await t.db.licenceAssignment.findFirstOrThrow({ include: { orderItem: true } });
  assert.equal(sold.orderItem.orderId, ob);
  await noViolations("B fulfilled");

  // an administrator restocks and retries A: A gets a different key
  await importKeys("EXP-SKU", keysOf("EXPR", 1));
  const retry = await shopAt(at(60)).fulfilmentPost(req("POST", "/api/fulfilment", { as: "admin:test-admin", body: { orderId: oa, keys: await staffChoice(t.db, oa, at(60)) } }));
  assert.equal(retry.status, 200);
  const all = await t.db.licenceAssignment.findMany({ include: { orderItem: true } });
  assert.deepEqual(all.map((x) => x.orderItem.orderId).sort(), [oa, ob].sort());
  assert.equal(new Set(all.map((x) => x.inventoryId)).size, 2);
  await noViolations("A retried after restock");
});

test("a lapsed hold on the last key does not make the product unorderable (cart check, order creation and stock agree with the reserve rule)", async () => {
  const v = await createVariant(t.db, { key: "last", sku: "LAST-SKU" });
  await importKeys("LAST-SKU", keysOf("LAST", 1));
  const a = await buyer("last-a@example.test");
  const b = await buyer("last-b@example.test");
  assert.equal((await placeOrder(a, [[v.publicId, 1]], "order-key-last-a", at(0))).status, 201);
  // A walks away. Later, B's cart add must see a sellable key.
  const later = await placeOrder(b, [[v.publicId, 1]], "order-key-last-b", at(30));
  assert.equal(later.status, 201, JSON.stringify(await later.clone().json()));
  await noViolations("sold on after an abandoned hold");
});

// =============================== 2. every screen agrees on stock ===============================

async function stockViews(v: { id: string; publicId: string }, now: Date) {
  const row = (await inventoryOverview(t.db, {}, { page: 1, pageSize: 50 }, now)).items.find((r) => r.variantId === v.id)!;
  const dash = (await dashboardCounts(t.db, now)).licences;
  const cart = (await getVariantsByIds(t.db, [v.id], "EUR", now))[0];
  return {
    admin: { available: row.available, reserved: row.reserved, sold: row.assigned, disabled: row.disabled, total: row.total },
    dashboard: { available: dash.available, reserved: dash.reserved, sold: dash.assigned + dash.delivered, total: dash.total },
    orderabilityStock: cart.stockQuantity,
  };
}

test("admin inventory, dashboard and the orderability stock agree at every step of the lifecycle, and total = available + reserved + sold + disabled", async () => {
  const v = await createVariant(t.db, { key: "views", sku: "VIEWS-SKU" });
  await importKeys("VIEWS-SKU", keysOf("VIEWS", 5));
  const check = async (label: string, now: Date, expect: { available: number; reserved: number; sold: number; disabled: number }) => {
    const s = await stockViews(v, now);
    assert.deepEqual({ available: s.admin.available, reserved: s.admin.reserved, sold: s.admin.sold, disabled: s.admin.disabled }, expect, `admin: ${label}`);
    assert.equal(s.admin.available + s.admin.reserved + s.admin.sold + s.admin.disabled, s.admin.total, `equation: ${label}`);
    assert.deepEqual([s.dashboard.available, s.dashboard.reserved, s.dashboard.sold, s.dashboard.total], [expect.available, expect.reserved, expect.sold, s.admin.total], `dashboard: ${label}`);
    assert.equal(s.orderabilityStock, expect.available, `what a customer can order: ${label}`);
    await noViolations(label);
  };
  await check("imported", NOW, { available: 5, reserved: 0, sold: 0, disabled: 0 });

  const a = await buyer("views-a@example.test");
  const b = await buyer("views-b@example.test");
  const c = await buyer("views-c@example.test");
  const oa = await orderIdOf(await placeOrder(a, [[v.publicId, 1]], "order-key-views-a", NOW));
  await check("1 reserved", NOW, { available: 4, reserved: 1, sold: 0, disabled: 0 });

  assert.equal((await hook("payment.paid", await startPay(a, oa, "pay-key-views-a"))).status, 200);
  await approve(oa);
  await check("1 fulfilled", NOW, { available: 4, reserved: 0, sold: 1, disabled: 0 });

  const ob = await orderIdOf(await placeOrder(b, [[v.publicId, 1]], "order-key-views-b", NOW));
  await check("another reserved", NOW, { available: 3, reserved: 1, sold: 1, disabled: 0 });
  await transitionStoredOrder(t.db, ob, "cancelled", { id: `customer:${b.id}` }, "cancel", NOW);
  await check("reservation cancelled", NOW, { available: 4, reserved: 0, sold: 1, disabled: 0 });

  await placeOrder(c, [[v.publicId, 1]], "order-key-views-c", NOW);
  await check("held again", NOW, { available: 3, reserved: 1, sold: 1, disabled: 0 });
  await check("the hold lapsed: sellable again, with no sweep", at(20), { available: 4, reserved: 0, sold: 1, disabled: 0 });
  assert.equal(await releaseExpiredReservations(t.db, at(20)), 1);
  await check("after the sweep (same figures)", at(20), { available: 4, reserved: 0, sold: 1, disabled: 0 });

  const spare = await t.db.licenceInventory.findFirstOrThrow({ where: { status: "available" } });
  assert.equal((await admin().licenceDisablePost(req("POST", `/api/admin/licences/${spare.id}/disable`, { body: { confirm: true, reason: "Supplier recalled" } }), ctx({ id: spare.id }))).status, 200);
  await check("one disabled", at(20), { available: 3, reserved: 0, sold: 1, disabled: 1 });

  // sell the rest: the last key goes, available hits 0
  for (let i = 0; i < 3; i++) {
    const who = await buyer(`views-last${i}@example.test`);
    const o = await orderIdOf(await placeOrder(who, [[v.publicId, 1]], `order-key-views-l${i}`, at(20)));
    assert.equal((await hook("payment.paid", await startPay(who, o, `pay-key-views-l${i}`, at(20)), at(20))).status, 200);
    await approve(o, at(20));
  }
  await check("last key sold", at(20), { available: 0, reserved: 0, sold: 4, disabled: 1 });
  assert.equal((await inventoryAlerts(t.db, 10, at(20)))[0]?.available, 0, "the alert list shows it as out of stock");
});

// =============================== 3. the database refuses impossible lifecycle states ===============================

test("the database refuses: a sold key without an assignment, a sold key going back on sale, and an assignment for another product or line", async () => {
  const v = await createVariant(t.db, { key: "db", sku: "DB-SKU" });
  const other = await createVariant(t.db, { key: "db2", sku: "DB2-SKU" });
  await importKeys("DB-SKU", keysOf("DB", 2));
  await importKeys("DB2-SKU", keysOf("DB2", 1));
  const who = await buyer("db@example.test");
  const o = await orderIdOf(await placeOrder(who, [[v.publicId, 1]], "order-key-db-1"));
  assert.equal((await hook("payment.paid", await startPay(who, o, "pay-key-db-1"))).status, 200);
  await approve(o);
  const sold = await t.db.licenceInventory.findFirstOrThrow({ where: { status: "assigned" } });
  const spare = await t.db.licenceInventory.findFirstOrThrow({ where: { variantId: v.id, status: "available" } });
  const foreign = await t.db.licenceInventory.findFirstOrThrow({ where: { variantId: other.id } });
  const item = await t.db.orderItem.findFirstOrThrow({ where: { orderId: o } });

  // delivered with no assignment
  await assert.rejects(t.sql(`UPDATE "LicenceInventory" SET status='delivered', "reservedForOrderItemId"=$2 WHERE id=$1`, [spare.id, item.id]), /assignment|violates/i);
  // a sold key can never go back on sale
  await assert.rejects(t.sql(`UPDATE "LicenceInventory" SET status='available', "reservedForOrderItemId"=NULL, "reservedUntil"=NULL WHERE id=$1`, [sold.id]), /sold|assignment/i);
  await assert.rejects(t.sql(`UPDATE "LicenceInventory" SET status='reserved' WHERE id=$1`, [sold.id]), /sold|assignment|violates/i);
  // an assignment for a key of another product
  await t.sql(`UPDATE "LicenceInventory" SET status='reserved', "reservedUntil"=now() + interval '1 hour', "reservedForOrderItemId"=$2 WHERE id=$1`, [foreign.id, item.id]);
  await assert.rejects(t.sql(`INSERT INTO "LicenceAssignment" (id, "orderItemId", "inventoryId") VALUES ('x1', $1, $2)`, [item.id, foreign.id]), /product|assignment/i);
  // an assignment for a key held by a different order line
  const item2 = await (async () => {
    const w = await buyer("db-2@example.test");
    const o2 = await orderIdOf(await placeOrder(w, [[v.publicId, 1]], "order-key-db-2"));
    return t.db.orderItem.findFirstOrThrow({ where: { orderId: o2 } });
  })();
  const held = await t.db.licenceInventory.findFirstOrThrow({ where: { reservedForOrderItemId: item2.id } });
  await assert.rejects(t.sql(`INSERT INTO "LicenceAssignment" (id, "orderItemId", "inventoryId") VALUES ('x2', $1, $2)`, [item.id, held.id]), /line|assignment/i);
  assert.equal((await t.db.licenceInventory.findUniqueOrThrow({ where: { id: sold.id } })).status, "assigned");
});

test("every CHECK constraint on the licence tables is validated (nothing is left NOT VALID)", async () => {
  const { rows } = await t.sql(`SELECT conname FROM pg_constraint WHERE contype = 'c' AND NOT convalidated AND conrelid::regclass::text IN ('"LicenceInventory"', '"LicenceAssignment"', '"LicenceBatch"')`);
  assert.deepEqual(rows.map((r) => r.conname), []);
});

// =============================== 4. disable / revoke safety ===============================

test("disabling is refused for every state except available, and nothing sold can return to the pool", async () => {
  const v = await createVariant(t.db, { key: "dis", sku: "DIS-SKU" });
  await importKeys("DIS-SKU", keysOf("DIS", 6));
  const who = await buyer("dis@example.test");
  const o = await orderIdOf(await placeOrder(who, [[v.publicId, 2]], "order-key-dis-1"));
  const keys = await t.db.licenceInventory.findMany({ orderBy: { createdAt: "asc" } });
  const reserved = keys.filter((k) => k.status === "reserved");
  // make one of each state
  assert.equal((await hook("payment.paid", await startPay(who, o, "pay-key-dis-1"))).status, 200);
  await approve(o);
  const [assignedKey, deliveredKey] = await t.db.licenceInventory.findMany({ where: { status: "assigned" }, orderBy: { createdAt: "asc" } });
  const assignment = await t.db.licenceAssignment.findFirstOrThrow({ where: { inventoryId: deliveredKey.id } });
  assert.equal((await shopAt().licenceReveal(req("POST", `/api/orders/${o}/licences/${assignment.id}/reveal`, { as: who.as, body: {} }), ctx({ id: o, assignmentId: assignment.id }))).status, 200);
  const o2 = await orderIdOf(await placeOrder(await buyer("dis2@example.test"), [[v.publicId, 1]], "order-key-dis-2"));
  const reservedKey = await t.db.licenceInventory.findFirstOrThrow({ where: { status: "reserved" } });
  const availableKey = await t.db.licenceInventory.findFirstOrThrow({ where: { status: "available" } });
  assert.ok(reserved.length === 2 && o2);
  await t.sql(`UPDATE "LicenceInventory" SET status='revoked' WHERE id=$1`, [assignedKey.id]); // the only way to reach revoked today is code
  const revokedKey = assignedKey;
  const invalidKey = await t.db.licenceInventory.findFirstOrThrow({ where: { status: "available", id: { not: availableKey.id } } });
  assert.equal((await admin().licenceDisablePost(req("POST", `/api/admin/licences/${invalidKey.id}/disable`, { body: { confirm: true, reason: "Recalled by supplier" } }), ctx({ id: invalidKey.id }))).status, 200);

  const disable = (id: string) => admin().licenceDisablePost(req("POST", `/api/admin/licences/${id}/disable`, { body: { confirm: true, reason: "Trying to pull it" } }), ctx({ id }));
  for (const [name, id] of [["reserved", reservedKey.id], ["delivered", deliveredKey.id], ["revoked", revokedKey.id], ["invalid", invalidKey.id]] as const) {
    const before = (await t.db.licenceInventory.findUniqueOrThrow({ where: { id } })).status;
    const res = await disable(id);
    assert.ok(res.status === 422 || res.status === 409, `${name}: ${res.status}`);
    assert.equal((await t.db.licenceInventory.findUniqueOrThrow({ where: { id } })).status, before, `${name} unchanged`);
  }
  assert.equal((await disable(availableKey.id)).status, 200);
  // none of the non-available keys can be released into stock by the release functions either
  assert.equal(await releaseExpiredReservations(t.db, at(60 * 24)), 1, "only the genuinely reserved, lapsed key is released");
  assert.equal(await releaseReservation(t.db, (await t.db.orderItem.findFirstOrThrow({ where: { orderId: o } })).id), 0, "sold keys are not released");
  const statuses = (await t.db.licenceInventory.findMany({ select: { id: true, status: true } })).filter((k) => [deliveredKey.id, revokedKey.id, invalidKey.id].includes(k.id)).map((k) => k.status).sort();
  assert.deepEqual(statuses, ["delivered", "invalid", "revoked"]);
  await noViolations("disable matrix");
});

// =============================== 5. object-level authorisation ===============================

test("customer isolation: ids, methods, query strings and roles cannot reach another customer's order or licence", async () => {
  const v = await createVariant(t.db, { key: "iso", sku: "ISO-SKU" });
  const KEYS = keysOf("ISO", 3);
  await importKeys("ISO-SKU", KEYS);
  const a = await buyer("iso-a@example.test");
  const b = await buyer("iso-b@example.test");
  const oa = await orderIdOf(await placeOrder(a, [[v.publicId, 1]], "order-key-iso-a"));
  const ob = await orderIdOf(await placeOrder(b, [[v.publicId, 1]], "order-key-iso-b"));
  assert.equal((await hook("payment.paid", await startPay(a, oa, "pay-key-iso-a"))).status, 200);
  assert.equal((await hook("payment.paid", await startPay(b, ob, "pay-key-iso-b"))).status, 200);
  await approve(oa);
  await approve(ob);
  const asgA = await t.db.licenceAssignment.findFirstOrThrow({ where: { orderItem: { orderId: oa } } });
  const asgB = await t.db.licenceAssignment.findFirstOrThrow({ where: { orderItem: { orderId: ob } } });
  const h = shopAt();
  const seen = async (r: Response) => {
    const text = await r.clone().text();
    assert.equal(KEYS.some((k) => text.includes(k)) || /keyCiphertext|keyFingerprint|\bat Object\.|prisma|SELECT /i.test(text), false, "no key, no internals");
    return r.status;
  };

  // A sees A
  assert.equal(await seen(await h.orderGet(req("GET", `/api/orders/${oa}`, { as: a.as }), ctx({ id: oa }))), 200);
  assert.equal(await seen(await h.licencesGet(req("GET", `/api/orders/${oa}/licences`, { as: a.as }), ctx({ id: oa }))), 200);
  // A cannot see B, by order id or by assignment id swap, with or without query tampering
  for (const path of [`/api/orders/${ob}`, `/api/orders/${ob}/licences`, `/api/orders/${ob}/licences?customerId=${a.id}`, `/api/orders/${ob}?as=${a.id}&customer=${a.id}`]) {
    const fn = path.includes("/licences") ? h.licencesGet : h.orderGet;
    assert.equal(await seen(await fn(req("GET", path, { as: a.as }), ctx({ id: ob }))), 404, path);
  }
  assert.equal(await seen(await h.licenceReveal(req("POST", `/api/orders/${ob}/licences/${asgB.id}/reveal`, { as: a.as, body: {} }), ctx({ id: ob, assignmentId: asgB.id }))), 404);
  assert.equal(await seen(await h.licenceReveal(req("POST", `/api/orders/${oa}/licences/${asgB.id}/reveal`, { as: a.as, body: {} }), ctx({ id: oa, assignmentId: asgB.id }))), 404, "B's assignment under A's own order");
  assert.equal(await seen(await h.licenceReveal(req("POST", `/api/orders/${ob}/licences/${asgA.id}/reveal`, { as: a.as, body: {} }), ctx({ id: ob, assignmentId: asgA.id }))), 404, "A's assignment under B's order");
  // another customer's order does not appear in A's list
  const list = await json(await h.ordersGet(req("GET", "/api/orders", { as: a.as })));
  assert.deepEqual(list.orders.map((o: { id: string }) => o.id), [oa]);
  // a forged cursor is a clean 400, not a database error
  const cursor = await h.ordersGet(req("GET", "/api/orders?cursor=' OR 1=1 --", { as: a.as }));
  assert.equal(await seen(cursor), 400);
  // methods: reading the reveal route or posting to the list is refused, not served
  assert.ok([404, 405].includes(await seen(await h.licenceReveal(req("GET", `/api/orders/${oa}/licences/${asgA.id}/reveal`, { as: a.as }), ctx({ id: oa, assignmentId: asgA.id })))));
  assert.equal(await seen(await h.licencesGet(req("POST", `/api/orders/${oa}/licences`, { as: a.as, body: {} }), ctx({ id: oa }))), 405);
  assert.equal(await seen(await h.orderGet(req("DELETE", `/api/orders/${oa}`, { as: a.as }), ctx({ id: oa }))), 405);
  // anonymous, and an administrator session on a customer-only route
  for (const who of ["none", "admin:test-admin"]) {
    const status = await seen(await h.licencesGet(req("GET", `/api/orders/${oa}/licences`, { as: who }), ctx({ id: oa })));
    assert.equal(status, who === "none" ? 401 : 403, who);
    const reveal = await seen(await h.licenceReveal(req("POST", `/api/orders/${oa}/licences/${asgA.id}/reveal`, { as: who, body: {} }), ctx({ id: oa, assignmentId: asgA.id })));
    assert.equal(reveal, who === "none" ? 401 : 403, who);
  }
  // hostile ids never reach the database as anything but a lookup
  for (const id of ["' OR 1=1 --", "x".repeat(5000), "%00", "..%2f..%2f", "undefined", "null", ""]) {
    for (const fn of [h.orderGet, h.licencesGet]) assert.equal(await seen(await fn(req("GET", `/api/orders/x`, { as: a.as }), ctx({ id }))), 404, JSON.stringify(id).slice(0, 20));
  }
});

// =============================== 6. the payment boundary ===============================

test("only a verified provider event can pay and fulfil an order; no customer request can", async () => {
  const v = await createVariant(t.db, { key: "bound", sku: "BOUND-SKU" });
  await importKeys("BOUND-SKU", keysOf("BOUND", 2));
  const who = await buyer("bound@example.test");
  const o = await orderIdOf(await placeOrder(who, [[v.publicId, 1]], "order-key-bound-1"));
  const payment = await startPay(who, o, "pay-key-bound-1");
  const h = shopAt();

  // a customer cannot fulfil, cannot send a "paid" flag, cannot post a webhook of their own making
  assert.equal((await h.fulfilmentPost(req("POST", "/api/fulfilment", { as: who.as, body: { orderId: o } }))).status, 403);
  assert.equal((await h.paymentsPost(req("POST", "/api/payments", { as: who.as, body: { orderId: o, status: "paid" }, headers: { "idempotency-key": "pay-key-bound-2" } }))).status, 400);
  const forged = fake.signEvent({ type: "payment.paid", providerPaymentId: payment.providerPaymentId!, amountCents: payment.amountCents, currency: payment.currency });
  const tampered = await h.webhook(new Request(`${SITE}/api/payments/webhook/fake`, { method: "POST", headers: { ...forged.headers, "x-fake-signature": "0".repeat(64) }, body: forged.rawBody }), ctx({ provider: "fake" }));
  assert.equal(tampered.status, 400);
  const order = await t.db.order.findUniqueOrThrow({ where: { id: o } });
  assert.deepEqual([order.status, order.paymentStatus, order.fulfilmentStatus], ["payment_pending", "pending", "unfulfilled"]);
  assert.equal(await t.db.licenceAssignment.count(), 0);

  // the real (fake-provider) signed event does
  assert.equal((await hook("payment.paid", payment)).status, 200);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: o } })).fulfilmentStatus, "unfulfilled", "the signed event pays; it does not deliver");
  assert.equal(await t.db.licenceAssignment.count(), 0);
  // only an administrator's explicit key selection delivers, and repeating it is idempotent
  assert.equal((await h.fulfilmentPost(req("POST", "/api/fulfilment", { as: "admin:test-admin", body: { orderId: o } }))).status, 422, "no selection, no delivery");
  assert.equal((await h.fulfilmentPost(req("POST", "/api/fulfilment", { as: "admin:test-admin", body: { orderId: o, keys: await staffChoice(t.db, o) } }))).status, 200);
  assert.equal(await t.db.licenceAssignment.count(), 1);
});

// =============================== 7. failure injection: nothing half-done ===============================

test("a database failure while reserving at order creation leaves no order, no reservation, no event", async () => {
  const v = await createVariant(t.db, { key: "f1", sku: "F1-SKU" });
  await importKeys("F1-SKU", keysOf("F1", 2));
  await t.sql(`CREATE OR REPLACE FUNCTION test_fail() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'simulated failure'; END; $$ LANGUAGE plpgsql`);
  await t.sql(`CREATE TRIGGER test_fail_reserved BEFORE INSERT ON "FulfilmentEvent" FOR EACH ROW WHEN (NEW.type = 'licence_reserved') EXECUTE FUNCTION test_fail()`);
  const who = await buyer("f1@example.test");
  const res = await placeOrder(who, [[v.publicId, 1]], "order-key-f1-1");
  assert.ok(res.status >= 500, `status ${res.status}`);
  assert.equal(/simulated|INSERT|SELECT/i.test(await res.text()), false);
  assert.equal(await t.db.order.count(), 0);
  assert.equal(await t.db.licenceInventory.count({ where: { status: "available" } }), 2);
  assert.equal(await t.db.fulfilmentEvent.count(), 0);
  assert.equal(await t.db.cart.count({ where: { status: "open" } }), 1, "the cart is still open for a retry");
  await t.sql(`DROP TRIGGER test_fail_reserved ON "FulfilmentEvent"`);
  const retry = await shopAt().ordersPost(req("POST", "/api/orders", { as: who.as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: { "idempotency-key": "order-key-f1-1" } }));
  assert.equal(retry.status, 201, "the same request retried after the fault succeeds");
  await noViolations("reserve failure + retry");
});

test("a database failure while releasing leaves the order and its reservation exactly as they were", async () => {
  const v = await createVariant(t.db, { key: "f2", sku: "F2-SKU" });
  await importKeys("F2-SKU", keysOf("F2", 2));
  const who = await buyer("f2@example.test");
  const o = await orderIdOf(await placeOrder(who, [[v.publicId, 2]], "order-key-f2-1"));
  await t.sql(`CREATE OR REPLACE FUNCTION test_fail() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'simulated failure'; END; $$ LANGUAGE plpgsql`);
  await t.sql(`CREATE TRIGGER test_fail_released BEFORE INSERT ON "FulfilmentEvent" FOR EACH ROW WHEN (NEW.type = 'reservation_released') EXECUTE FUNCTION test_fail()`);
  await assert.rejects(transitionStoredOrder(t.db, o, "cancelled", { id: `customer:${who.id}` }, "cancel", NOW));
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: o } })).status, "pending", "the order did not become cancelled");
  assert.equal(await t.db.licenceInventory.count({ where: { status: "reserved" } }), 2, "no partial release");
  assert.equal(await t.db.orderStatusEvent.count({ where: { orderId: o, toStatus: "cancelled" } }), 0);
  const item = await t.db.orderItem.findFirstOrThrow({ where: { orderId: o } });
  await assert.rejects(releaseReservation(t.db, item.id));
  assert.equal(await t.db.licenceInventory.count({ where: { status: "reserved" } }), 2);
  await t.sql(`DROP TRIGGER test_fail_released ON "FulfilmentEvent"`);
  await transitionStoredOrder(t.db, o, "cancelled", { id: `customer:${who.id}` }, "cancel", NOW);
  assert.equal(await t.db.licenceInventory.count({ where: { status: "available" } }), 2);
  await noViolations("release failure + retry");
});

test("a database failure at the very end of fulfilment rolls back every assignment, status change and event", async () => {
  const v = await createVariant(t.db, { key: "f3", sku: "F3-SKU" });
  await importKeys("F3-SKU", keysOf("F3", 3));
  const who = await buyer("f3@example.test");
  const o = await orderIdOf(await placeOrder(who, [[v.publicId, 3]], "order-key-f3-1"));
  await t.sql(`UPDATE "Order" SET status='paid', "paymentStatus"='paid' WHERE id=$1`, [o]);
  const eventsBefore = await t.db.fulfilmentEvent.count();
  await t.sql(`CREATE OR REPLACE FUNCTION test_fail() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'simulated failure'; END; $$ LANGUAGE plpgsql`);
  await t.sql(`CREATE TRIGGER test_fail_fulfilled BEFORE INSERT ON "FulfilmentEvent" FOR EACH ROW WHEN (NEW.type = 'order_fulfilled') EXECUTE FUNCTION test_fail()`);
  await assert.rejects(staffFulfil(t.db, o));
  const order = await t.db.order.findUniqueOrThrow({ where: { id: o } });
  assert.deepEqual([order.status, order.fulfilmentStatus], ["paid", "unfulfilled"]);
  assert.equal(await t.db.licenceAssignment.count(), 0);
  assert.equal(await t.db.licenceInventory.count({ where: { status: "reserved" } }), 3);
  assert.equal(await t.db.fulfilmentEvent.count(), eventsBefore, "assigned events rolled back with the rest");
  assert.equal(await t.db.orderStatusEvent.count({ where: { orderId: o, toStatus: "fulfilled" } }), 0);
  await t.sql(`DROP TRIGGER test_fail_fulfilled ON "FulfilmentEvent"`);
  assert.equal((await staffFulfil(t.db, o)).ok, true);
  assert.equal(await t.db.licenceAssignment.count(), 3);
  await noViolations("fulfil failure + retry");
});

// =============================== 8. idempotency ===============================

test("webhook replay, customer refresh and admin retry never consume a second key", async () => {
  const v = await createVariant(t.db, { key: "idem2", sku: "IDEM2-SKU" });
  await importKeys("IDEM2-SKU", keysOf("IDEM2", 4));
  const who = await buyer("idem2@example.test");
  const o = await orderIdOf(await placeOrder(who, [[v.publicId, 2]], "order-key-idem2-1"));
  const payment = await startPay(who, o, "pay-key-idem2-1");
  const replies = await Promise.all([hook("payment.paid", payment), hook("payment.paid", payment), hook("payment.paid", payment)]);
  assert.ok(replies.every((r) => r.status === 200));
  // refresh: the same order request again returns the same order, the same pay request the same payment
  const again = await placeOrder(who, [[v.publicId, 2]], "order-key-idem2-1");
  assert.ok([200, 201].includes(again.status));
  assert.equal(await t.db.order.count(), 1);
  const payAgain = await shopAt().paymentsPost(req("POST", "/api/payments", { as: who.as, body: { orderId: o }, headers: { "idempotency-key": "pay-key-idem2-1" } }));
  assert.ok(payAgain.status < 500);
  assert.equal(await t.db.payment.count(), 1);
  assert.equal(await t.db.licenceAssignment.count(), 0, "three webhook deliveries assign nothing");
  const keys = await staffChoice(t.db, o);
  for (let i = 0; i < 3; i++) assert.equal((await shopAt().fulfilmentPost(req("POST", "/api/fulfilment", { as: "admin:test-admin", body: { orderId: o, keys } }))).status, 200);
  assert.equal(await t.db.licenceAssignment.count(), 2);
  assert.equal(await t.db.licenceInventory.count({ where: { status: "available" } }), 2);
  assert.equal(await t.db.fulfilmentEvent.count({ where: { orderId: o, type: "order_fulfilled" } }), 1);
  await noViolations("replays");
});

// =============================== 9. import safety regression ===============================

test("import: TXT works, a corrupt file, a macro workbook and legacy xls are refused, overlapping concurrent imports stock each key once, and no response or log carries a key or ciphertext", async () => {
  const v = await createVariant(t.db, { key: "imp", sku: "IMP-SKU" });
  const post = (body: unknown) => admin().licenceImport(req("POST", "/api/admin/licences/import", { body }));
  const txt = await post({ mode: "commit", format: "txt", content: keysOf("TXTK", 3).join("\n"), product: "test-imp" });
  assert.equal(txt.status, 201);

  const refusals: [string, Record<string, unknown>][] = [
    ["corrupt xlsx", { format: "xlsx", contentBase64: Buffer.from("PK\u0003\u0004 not really a zip at all, just text").toString("base64") }],
    ["macro xlsx", { format: "xlsx", contentBase64: xlsx([["product", "license_key"], ["IMP-SKU", "MACROKEY-0001"]], { extra: [{ name: "xl/vbaProject.bin", data: "m" }] }).toString("base64") }],
    ["legacy xls", { format: "xlsx", contentBase64: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]).toString("base64") }],
    ["duplicate headers", { format: "csv", content: "product,license_key,key\nIMP-SKU,HDRKEY-0001,HDRKEY-0002\n" }],
    ["empty", { format: "csv", content: "   \n" }],
  ];
  for (const [name, body] of refusals) {
    const res = await post({ mode: "commit", ...body });
    assert.equal(res.status, 400, name);
    const text = await res.text();
    assert.equal(/MACROKEY|HDRKEY/.test(text), false, `${name}: no key echoed`);
  }
  assert.equal(await t.db.licenceInventory.count(), 3);

  // overlapping files racing: the union is stocked, each key once, and every batch's count matches its rows
  const fileA = keysOf("OVER", 30);
  const fileB = keysOf("OVER", 45).slice(15);
  const csv = (ks: string[]) => ["product,license_key,region", ...ks.map((k) => `IMP-SKU,${k},`)].join("\n");
  const results = await Promise.all([post({ mode: "commit", format: "csv", content: csv(fileA), acceptSkipped: true }), post({ mode: "commit", format: "csv", content: csv(fileB), acceptSkipped: true })]);
  assert.ok(results.every((r) => r.status === 201 || r.status === 409));
  assert.equal(await t.db.licenceInventory.count({ where: { variantId: v.id } }), 3 + 45, "the union, each key once");
  const batches = await t.db.licenceBatch.findMany();
  for (const b of batches) assert.equal(await t.db.licenceInventory.count({ where: { batchId: b.id } }), b.keyCount, "a batch says exactly what it holds");

  // a failure carrying the whole failing row (PostgreSQL puts it in the error DETAIL) must not reach the response or the logs
  await t.sql(`ALTER TABLE "LicenceInventory" ADD CONSTRAINT test_always_fails CHECK (status <> 'available' OR "createdAt" < '2000-01-01') NOT VALID`);
  logs.length = 0;
  const failing = await post({ mode: "commit", format: "csv", content: csv(["LEAKCHECK-KEY-0001", "LEAKCHECK-KEY-0002"]) });
  assert.ok(failing.status >= 500);
  const body = await failing.text();
  const row = await t.db.licenceInventory.findFirstOrThrow({ select: { keyCiphertext: true, keyFingerprint: true } });
  const everything = body + logs.join("\n");
  assert.equal(/LEAKCHECK/.test(everything) || everything.includes("v1.") || everything.includes(row.keyFingerprint.slice(0, 16)), false, "no key, ciphertext or fingerprint in the error response or the logs");
  assert.equal(await t.db.licenceInventory.count({ where: { variantId: v.id } }), 3 + 45, "and the failed import stored nothing");
  void customerSession;
});

// =============================== closed shop, open library ===============================

test("with ordering closed, a customer can still list their orders, open them, list and reveal their licences, but cannot buy", async () => {
  const v = await createVariant(t.db, { key: "closed", sku: "CLOSED-SKU" });
  const KEYS = keysOf("CLOSED", 2);
  await importKeys("CLOSED-SKU", KEYS);
  const who = await buyer("closed@example.test");
  const o = await orderIdOf(await placeOrder(who, [[v.publicId, 1]], "order-key-closed-1"));
  assert.equal((await hook("payment.paid", await startPay(who, o, "pay-key-closed-1"))).status, 200);
  await approve(o);

  // the shop closes (here: tax rules missing, which makes commerce fail closed)
  const closed = buildHandlers(testDeps(t.db, { now: NOW, env: { NEXT_PUBLIC_SITE_URL: SITE, ENCRYPTION_KEY: ENABLED_ENV.ENCRYPTION_KEY, COMMERCE_ENABLED: "true" } }));
  assert.equal((await closed.cartItemsPost(req("POST", "/api/cart/items", { as: who.as, body: { variantId: v.publicId, quantity: 1 } }))).status, 503, "buying is closed");
  assert.equal((await closed.ordersPost(req("POST", "/api/orders", { as: who.as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: { "idempotency-key": "order-key-closed-2" } }))).status, 503);
  const list = await closed.ordersGet(req("GET", "/api/orders", { as: who.as }));
  assert.equal(list.status, 200);
  assert.deepEqual((await json(list)).orders.map((x: { id: string }) => x.id), [o]);
  assert.equal((await closed.orderGet(req("GET", `/api/orders/${o}`, { as: who.as }), ctx({ id: o }))).status, 200);
  const licences = await json(await closed.licencesGet(req("GET", `/api/orders/${o}/licences`, { as: who.as }), ctx({ id: o })));
  const id = licences.items[0].licences[0].id as string;
  const reveal = await closed.licenceReveal(req("POST", `/api/orders/${o}/licences/${id}/reveal`, { as: who.as, body: {} }), ctx({ id: o, assignmentId: id }));
  assert.equal(reveal.status, 200);
  assert.ok(KEYS.includes((await json(reveal)).licenceKey));
  // and the list is still only theirs
  const other = await buyer("closed-other@example.test");
  assert.deepEqual((await json(await closed.ordersGet(req("GET", "/api/orders", { as: other.as })))).orders, []);
});

// =============================== the storefront sells what the reserve rule sells ===============================

test("the storefront treats a key whose hold has lapsed as orderable, whatever the server's time zone", async () => {
  const { createStorefrontRepository } = await import("../repositories/storefrontCatalogue");
  const { isOrderable } = await import("../../lib/format");
  const v = await createVariant(t.db, { key: "shop", sku: "SHOP-SKU" });
  await importKeys("SHOP-SKU", keysOf("SHOP", 1));
  const who = await buyer("shop@example.test");
  await placeOrder(who, [[v.publicId, 1]], "order-key-shop-1", new Date(Date.now()));
  const repo = createStorefrontRepository(t.db);
  const view = async () => (await repo.resolveSlug("test-shop"))!.product;
  assert.equal(isOrderable(await view()), false, "while the hold is live the last key is taken");
  // the hold ran out an hour ago (a UTC instant, written the way the application writes it)
  await t.db.licenceInventory.updateMany({ where: { status: "reserved" }, data: { reservedUntil: new Date(Date.now() - 60 * MIN) } });
  assert.equal(isOrderable(await view()), true, "a lapsed hold is sellable again");
  // and an hour from now it is held again
  await t.db.licenceInventory.updateMany({ where: { status: "reserved" }, data: { reservedUntil: new Date(Date.now() + 60 * MIN) } });
  assert.equal(isOrderable(await view()), false);
});

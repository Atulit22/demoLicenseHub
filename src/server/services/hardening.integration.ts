// Part 3 audit probes: adversarial scenarios against real PostgreSQL through the real handlers. Each test ends by asking the
// database whether it is in an impossible state (src/server/testing/invariants.ts). Keys are synthetic strings.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { buildAdminApi } from "../admin/api";
import { createFakePaymentProvider } from "../commerce/providers/fake";
import { inventoryAlerts, inventoryOverview, dashboardCounts } from "../repositories/adminCommerce";
import { fulfilOrder, releaseExpiredReservations } from "../repositories/licences";
import { transitionStoredOrder } from "../repositories/orders";
import { setLogSink } from "../logger";
import { inventoryViolations } from "../testing/invariants";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, CONSENT, createCustomer, createVariant, customerSession, ENABLED_ENV, NOW, staffFulfil, SITE, testDeps } from "../testing/fixtures";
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
  await t.sql(`DROP TRIGGER IF EXISTS test_fail_audit ON "AdminAuditLog"`);
  await t.reset();
  logs.length = 0;
  await t.db.adminUser.create({ data: { id: "test-admin", email: "root@example.test", name: "Test Root", role: "super_admin", status: "active", passwordHash: "x" } });
});

const admin = (role: "admin" | "super_admin" = "super_admin") => buildAdminApi(testDeps(t.db, { session: { kind: "admin", id: "test-admin", role } }) as never);
const shop = () => buildHandlers(testDeps(t.db, {}));
const ctx = (params: Record<string, string>) => ({ params: Promise.resolve(params) });
const json = async (r: Response) => (await r.json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function req(method: string, path: string, o: { body?: unknown; as?: string } = {}): Request {
  const headers: Record<string, string> = { origin: SITE, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.as ? { "x-test-session": o.as } : {}) };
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
async function placeOrder(who: { as: string }, publicId: string, quantity: number, key: string) {
  const h = shop();
  await h.cartCreate(req("POST", "/api/cart", { as: who.as, body: {} }));
  const add = await h.cartItemsPost(req("POST", "/api/cart/items", { as: who.as, body: { variantId: publicId, quantity } }));
  if (![200, 201].includes(add.status)) return add;
  return h.ordersPost(new Request(`${SITE}/api/orders`, { method: "POST", headers: { origin: SITE, "content-type": "application/json", "x-test-session": who.as, "idempotency-key": key }, body: JSON.stringify({ billingAddress: ADDRESS, consent: CONSENT }) }));
}
async function startPay(who: { as: string }, orderId: string, key: string) {
  const res = await shop().paymentsPost(new Request(`${SITE}/api/payments`, { method: "POST", headers: { origin: SITE, "content-type": "application/json", "x-test-session": who.as, "idempotency-key": key }, body: JSON.stringify({ orderId }) }));
  assert.equal(res.status, 201, JSON.stringify(await res.clone().json()));
  return t.db.payment.findFirstOrThrow({ where: { orderId }, orderBy: { createdAt: "desc" } });
}
function hook(type: "payment.paid" | "payment.failed", p: { providerPaymentId: string | null; amountCents: number; currency: string }) {
  const signed = fake.signEvent({ type, providerPaymentId: p.providerPaymentId!, amountCents: p.amountCents, currency: p.currency, ...(type === "payment.failed" ? { failureCode: "card_declined" } : {}) });
  return shop().webhook(new Request(`${SITE}/api/payments/webhook/fake`, { method: "POST", headers: signed.headers, body: signed.rawBody }), ctx({ provider: "fake" }));
}
const noViolations = async (label: string) => assert.deepEqual(await inventoryViolations(t), [], `invariants after: ${label}`);
const rows = async () => (await inventoryOverview(t.db, {}, { page: 1, pageSize: 50 })).items;

// =============================== lifecycle invariants ===============================

test("the inventory equation and every cross-table invariant hold after each step of the lifecycle", async () => {
  const v = await createVariant(t.db, { key: "inv", sku: "INV-SKU" });
  await noViolations("empty");
  await importKeys("INV-SKU", keysOf("INV", 8));
  await noViolations("import");

  const a = await buyer("inv-a@example.test");
  const b = await buyer("inv-b@example.test");
  const c = await buyer("inv-c@example.test");
  const oa = (await json(await placeOrder(a, v.publicId, 2, "order-key-inv-a"))).order.id as string;
  await noViolations("reservation");
  const ob = (await json(await placeOrder(b, v.publicId, 1, "order-key-inv-b"))).order.id as string;
  const oc = (await json(await placeOrder(c, v.publicId, 1, "order-key-inv-c"))).order.id as string;

  const pa = await startPay(a, oa, "pay-key-inv-a");
  assert.equal((await hook("payment.paid", pa)).status, 200);
  assert.equal((await staffFulfil(t.db, oa)).ok, true); // payment never delivers: staff select the keys
  await noViolations("payment + fulfilment");

  const pb = await startPay(b, ob, "pay-key-inv-b");
  assert.equal((await hook("payment.failed", pb)).status, 200);
  await noViolations("failed payment");

  await transitionStoredOrder(t.db, oc, "cancelled", { id: `customer:${c.id}` }, "changed my mind", NOW);
  await noViolations("cancellation");

  const spare = await t.db.licenceInventory.findFirstOrThrow({ where: { status: "available" } });
  assert.equal((await admin().licenceDisablePost(req("POST", `/api/admin/licences/${spare.id}/disable`, { body: { confirm: true, reason: "Supplier recalled it" } }), ctx({ id: spare.id }))).status, 200);
  await noViolations("disablement");

  const d = await buyer("inv-d@example.test");
  await placeOrder(d, v.publicId, 1, "order-key-inv-d");
  assert.equal(await releaseExpiredReservations(t.db, new Date(NOW.getTime() + 20 * 60_000)), 1);
  await noViolations("reservation expiry");

  const [row] = await rows();
  // 8 keys: 2 sold, 1 disabled, 5 sellable (3 returned by the failed and cancelled orders + the expired hold + 1 never touched)
  assert.deepEqual([row.total, row.assigned, row.disabled, row.available + row.reserved], [8, 2, 1, 5]);
  assert.equal(row.available + row.reserved + row.assigned + row.disabled, row.total);
});

// =============================== races ===============================

test("disabling a key while it is being reserved: never both, and never a disabled key in an order", async () => {
  for (let round = 0; round < 6; round++) {
    await t.reset();
    await t.db.adminUser.create({ data: { id: "test-admin", email: "root@example.test", name: "Test Root", role: "super_admin", status: "active", passwordHash: "x" } });
    const v = await createVariant(t.db, { key: `race${round}`, sku: `RACE${round}-SKU` });
    await importKeys(`RACE${round}-SKU`, keysOf(`RACE${round}`, 1));
    const key = await t.db.licenceInventory.findFirstOrThrow();
    const who = await buyer(`race${round}@example.test`);
    const [disabled, order] = await Promise.all([
      admin().licenceDisablePost(req("POST", `/api/admin/licences/${key.id}/disable`, { body: { confirm: true, reason: "Recalled by supplier" } }), ctx({ id: key.id })),
      placeOrder(who, v.publicId, 1, `order-key-race-${round}`),
    ]);
    const after = await t.db.licenceInventory.findUniqueOrThrow({ where: { id: key.id } });
    if (disabled.status === 200) {
      assert.equal(after.status, "invalid");
      assert.notEqual(order.status, 201, "an order must not hold a key that was disabled");
    } else {
      assert.equal(disabled.status, 409);
      assert.equal(order.status, 201);
      assert.equal(after.status, "reserved");
    }
    await noViolations(`race round ${round}`);
  }
});

test("a payment and a cancellation racing on one order end in one consistent state", async () => {
  for (let round = 0; round < 4; round++) {
    await t.reset();
    await t.db.adminUser.create({ data: { id: "test-admin", email: "root@example.test", name: "Test Root", role: "super_admin", status: "active", passwordHash: "x" } });
    const v = await createVariant(t.db, { key: `pc${round}`, sku: `PC${round}-SKU` });
    await importKeys(`PC${round}-SKU`, keysOf(`PC${round}`, 2));
    const who = await buyer(`pc${round}@example.test`);
    const orderId = (await json(await placeOrder(who, v.publicId, 1, `order-key-pc-${round}`))).order.id as string;
    const payment = await startPay(who, orderId, `pay-key-pc-${round}`);
    await Promise.allSettled([hook("payment.paid", payment), transitionStoredOrder(t.db, orderId, "cancelled", { id: `customer:${who.id}` }, "cancel", NOW)]);
    const order = await t.db.order.findUniqueOrThrow({ where: { id: orderId } });
    const sold = await t.db.licenceAssignment.count();
    if (order.status === "fulfilled") assert.equal(sold, 1);
    else assert.equal(sold, 0, `order ${order.status} must not own a licence`);
    await noViolations(`pay/cancel round ${round}`);
  }
});

test("a payment that arrives after the order was cancelled takes no licence", async () => {
  const v = await createVariant(t.db, { key: "late", sku: "LATE-SKU" });
  await importKeys("LATE-SKU", keysOf("LATE", 1));
  const who = await buyer("late@example.test");
  const orderId = (await json(await placeOrder(who, v.publicId, 1, "order-key-late-1"))).order.id as string;
  const payment = await startPay(who, orderId, "pay-key-late-1");
  await transitionStoredOrder(t.db, orderId, "cancelled", { id: `customer:${who.id}` }, "cancel", NOW);
  const res = await hook("payment.paid", payment);
  assert.ok(res.status < 500, `status ${res.status}`);
  assert.equal(await t.db.licenceAssignment.count(), 0);
  const [row] = await rows();
  assert.deepEqual([row.available, row.assigned], [1, 0], "the key is back in the pool");
  const order = await t.db.order.findUniqueOrThrow({ where: { id: orderId } });
  assert.notEqual(order.fulfilmentStatus, "fulfilled");
  await noViolations("late payment");
});

// =============================== refunds and access ===============================

test("after a refund the customer can no longer list or reveal that order's licence", async () => {
  const v = await createVariant(t.db, { key: "refund", sku: "REFUND-SKU" });
  await importKeys("REFUND-SKU", keysOf("REFUND", 2));
  const who = await buyer("refund@example.test");
  const orderId = (await json(await placeOrder(who, v.publicId, 1, "order-key-refund-1"))).order.id as string;
  assert.equal((await hook("payment.paid", await startPay(who, orderId, "pay-key-refund-1"))).status, 200);
  assert.equal((await staffFulfil(t.db, orderId)).ok, true); // payment never delivers: staff select the key
  const assignment = await t.db.licenceAssignment.findFirstOrThrow();
  const reveal = () => shop().licenceReveal(req("POST", `/api/orders/${orderId}/licences/${assignment.id}/reveal`, { as: who.as, body: {} }), ctx({ id: orderId, assignmentId: assignment.id }));
  assert.equal((await reveal()).status, 200, "a paid order shows its licence");

  await transitionStoredOrder(t.db, orderId, "refunded", { id: "admin:test-admin" }, "refund", NOW);
  assert.equal((await reveal()).status, 404, "a refunded order no longer reveals its key");
  const list = await json(await shop().licencesGet(req("GET", `/api/orders/${orderId}/licences`, { as: who.as }), ctx({ id: orderId })));
  assert.deepEqual(list.items.map((i: { licences: unknown[] }) => i.licences.length), [0]);
  await noViolations("refund");
});

test("an undelivered or sold key cannot be pulled out of an order by the admin disable action", async () => {
  const v = await createVariant(t.db, { key: "nodis", sku: "NODIS-SKU" });
  await importKeys("NODIS-SKU", keysOf("NODIS", 2));
  const who = await buyer("nodis@example.test");
  const orderId = (await json(await placeOrder(who, v.publicId, 1, "order-key-nodis-1"))).order.id as string;
  const held = await t.db.licenceInventory.findFirstOrThrow({ where: { status: "reserved" } });
  const disable = (id: string) => admin().licenceDisablePost(req("POST", `/api/admin/licences/${id}/disable`, { body: { confirm: true, reason: "Trying to pull it" } }), ctx({ id }));
  assert.equal((await disable(held.id)).status, 422, "reserved");
  assert.equal((await hook("payment.paid", await startPay(who, orderId, "pay-key-nodis-1"))).status, 200);
  assert.equal((await staffFulfil(t.db, orderId)).ok, true); // payment never delivers: staff select the key
  assert.equal((await disable(held.id)).status, 422, "sold");
  assert.equal((await t.db.licenceInventory.findUniqueOrThrow({ where: { id: held.id } })).status, "assigned");
  await noViolations("disable refusals");
});

// =============================== the database refuses impossible states ===============================

test("the database itself refuses a key that is both available and reserved, or sold without an order line", async () => {
  const v = await createVariant(t.db, { key: "cons", sku: "CONS-SKU" });
  await importKeys("CONS-SKU", keysOf("CONS", 1));
  const key = await t.db.licenceInventory.findFirstOrThrow({ where: { variantId: v.id } });
  await assert.rejects(t.sql(`UPDATE "LicenceInventory" SET "reservedUntil" = now() WHERE id = $1`, [key.id]), /check|violates/i, "available with an expiry");
  await assert.rejects(t.sql(`UPDATE "LicenceInventory" SET status = 'assigned' WHERE id = $1`, [key.id]), /check|violates|assignment/i, "sold with no order line");
  await assert.rejects(t.sql(`UPDATE "LicenceInventory" SET status = 'delivered' WHERE id = $1`, [key.id]), /check|violates|assignment/i, "delivered with no order line");
  assert.equal((await t.db.licenceInventory.findUniqueOrThrow({ where: { id: key.id } })).status, "available");
});

// =============================== stock the admin sees ===============================

test("a hold that has lapsed counts as sellable stock on the admin screens, as it is for the next buyer", async () => {
  const v = await createVariant(t.db, { key: "lapse2", sku: "LAPSE2-SKU" });
  await importKeys("LAPSE2-SKU", keysOf("LAPSE2", 2));
  const who = await buyer("lapse2@example.test");
  await placeOrder(who, v.publicId, 1, "order-key-lapse2-1");
  // the hold ran out an hour ago and nothing swept it (there is no scheduler)
  await t.sql(`UPDATE "LicenceInventory" SET "reservedUntil" = (now() AT TIME ZONE 'UTC') - interval '1 hour' WHERE status = 'reserved'`);
  const [row] = await rows();
  assert.deepEqual([row.available, row.reserved, row.total], [2, 0, 2]);
  const counts = await dashboardCounts(t.db);
  assert.deepEqual([counts.licences.available, counts.licences.reserved], [2, 0]);
  // and the low-stock alert agrees: with the default threshold of 10 both keys are "low", not "out"
  const alerts = await inventoryAlerts(t.db);
  assert.equal(alerts[0].available, 2);
});

// =============================== secrets in logs and errors ===============================

test("a failed import and a failed fulfilment write no key to the logs or the error response", async () => {
  const v = await createVariant(t.db, { key: "leak", sku: "LEAK-SKU" });
  const KEYS = keysOf("LEAKY", 3);
  await t.sql(`CREATE OR REPLACE FUNCTION test_fail_audit() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'boom'; END; $$ LANGUAGE plpgsql`);
  await t.sql(`CREATE TRIGGER test_fail_audit BEFORE INSERT ON "AdminAuditLog" FOR EACH ROW WHEN (NEW.action = 'licence.import') EXECUTE FUNCTION test_fail_audit()`);
  const csv = ["product,license_key,region", ...KEYS.map((k) => `LEAK-SKU,${k},`)].join("\n");
  const res = await admin().licenceImport(req("POST", "/api/admin/licences/import", { body: { mode: "commit", format: "csv", content: csv } }));
  assert.ok(res.status >= 500);
  const body = await res.text();
  assert.equal(KEYS.some((k) => body.includes(k) || logs.join("\n").includes(k)), false);
  await t.sql(`DROP TRIGGER test_fail_audit ON "AdminAuditLog"`);

  await importKeys("LEAK-SKU", KEYS);
  const who = await buyer("leak@example.test");
  const orderId = (await json(await placeOrder(who, v.publicId, 1, "order-key-leak-1"))).order.id as string;
  assert.equal((await hook("payment.paid", await startPay(who, orderId, "pay-key-leak-1"))).status, 200);
  assert.equal((await staffFulfil(t.db, orderId)).ok, true); // payment never delivers: staff select the key
  const everything = logs.join("\n") + JSON.stringify(await t.db.fulfilmentEvent.findMany()) + JSON.stringify(await t.db.adminAuditLog.findMany()) + JSON.stringify(await t.db.orderStatusEvent.findMany());
  assert.equal(KEYS.some((k) => everything.includes(k)), false, "no raw key in logs, audit, fulfilment trail or order events");
  await noViolations("log hygiene run");
});

// =============================== who may do what ===============================

test("customers and anonymous callers cannot reach any licence administration endpoint, by id or by list", async () => {
  const v = await createVariant(t.db, { key: "acl", sku: "ACL-SKU" });
  await importKeys("ACL-SKU", keysOf("ACL", 1));
  const key = await t.db.licenceInventory.findFirstOrThrow({ where: { variantId: v.id } });
  const batch = await t.db.licenceBatch.findFirstOrThrow();
  const calls = (session: ReturnType<typeof customerSession> | null) => {
    const a = buildAdminApi(testDeps(t.db, { session, env: ENABLED_ENV }) as never);
    return [
      a.licences(req("GET", "/api/admin/licences")),
      a.licenceGet(req("GET", `/api/admin/licences/${key.id}`), ctx({ id: key.id })),
      a.licenceBatches(req("GET", "/api/admin/licence-batches")),
      a.licenceBatchGet(req("GET", `/api/admin/licence-batches/${batch.id}`), ctx({ id: batch.id })),
      a.licenceDisablePost(req("POST", `/api/admin/licences/${key.id}/disable`, { body: { confirm: true, reason: "customer trying" } }), ctx({ id: key.id })),
      a.licenceImport(req("POST", "/api/admin/licences/import", { body: { mode: "commit", format: "csv", content: "product,license_key\nACL-SKU,CUSTOMER-INJECTED-1\n" } })),
      a.audit(req("GET", "/api/admin/audit")),
    ];
  };
  for (const [who, expected] of [[null, 401], [customerSession("someone"), 403]] as const) {
    const statuses = await Promise.all(calls(who));
    assert.deepEqual(statuses.map((r) => r.status), statuses.map(() => expected), String(who?.kind ?? "anonymous"));
  }
  assert.equal(await t.db.licenceInventory.count(), 1, "nothing was added");
  // the plain "admin" role may restock but may not read the audit log
  const plain = admin("admin");
  assert.equal((await plain.licenceImport(req("POST", "/api/admin/licences/import", { body: { mode: "preview", format: "csv", content: "product,license_key\nACL-SKU,ADMIN-ROLE-KEY-1\n" } }))).status, 200);
  assert.equal((await plain.audit(req("GET", "/api/admin/audit"))).status, 403);
});

test("unrelated fulfilment is not reachable by guessing: wrong ids are plain 404s for customers", async () => {
  const who = await buyer("ids@example.test");
  for (const id of ["clnotarealidxxxxxxxxxxxxx", "../../etc/passwd", "x".repeat(300)]) {
    assert.equal((await shop().licencesGet(req("GET", `/api/orders/${id}/licences`, { as: who.as }), ctx({ id }))).status, 404);
    assert.equal((await shop().licenceReveal(req("POST", `/api/orders/${id}/licences/${id}/reveal`, { as: who.as, body: {} }), ctx({ id, assignmentId: id }))).status, 404);
  }
  void fulfilOrder;
});

// =============================== what the admin can learn about one key ===============================

test("the admin can see which order consumed a key and what happened to it, without the key", async () => {
  const v = await createVariant(t.db, { key: "trail2", sku: "TRAIL2-SKU" });
  const KEYS = keysOf("TRAIL2", 2);
  await importKeys("TRAIL2-SKU", KEYS);
  const who = await buyer("trail2@example.test");
  const orderId = (await json(await placeOrder(who, v.publicId, 1, "order-key-trail2-1"))).order.id as string;
  assert.equal((await hook("payment.paid", await startPay(who, orderId, "pay-key-trail2-1"))).status, 200);
  assert.equal((await staffFulfil(t.db, orderId)).ok, true); // payment never delivers: staff select the key
  const assignment = await t.db.licenceAssignment.findFirstOrThrow();
  assert.equal((await shop().licenceReveal(req("POST", `/api/orders/${orderId}/licences/${assignment.id}/reveal`, { as: who.as, body: {} }), ctx({ id: orderId, assignmentId: assignment.id }))).status, 200);

  const res = await admin().licenceGet(req("GET", `/api/admin/licences/${assignment.inventoryId}`), ctx({ id: assignment.inventoryId }));
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.equal(KEYS.some((k) => text.includes(k)), false);
  const { data } = JSON.parse(text);
  assert.equal(data.licence.order.id, orderId, "which order consumed this key");
  assert.deepEqual(data.trail.map((e: { type: string }) => e.type), ["licence_reserved", "licence_reserved", "licence_assigned", "licence_delivered"]); // the checkout hold, then the staff selection
  // the untouched key has no history
  const other = await t.db.licenceInventory.findFirstOrThrow({ where: { id: { not: assignment.inventoryId } } });
  const untouched = JSON.parse(await (await admin().licenceGet(req("GET", `/api/admin/licences/${other.id}`), ctx({ id: other.id }))).text()).data;
  assert.deepEqual(untouched.trail, []);
});

// =============================== repeated submissions ===============================

test("submitting the same import twice (a double click, a retry after a timeout) stocks it once and records one batch", async () => {
  const v = await createVariant(t.db, { key: "dup", sku: "DUP-SKU" });
  const csv = ["product,license_key,region", ...keysOf("DUP", 5).map((k) => `DUP-SKU,${k},`)].join("\n");
  const send = () => admin().licenceImport(req("POST", "/api/admin/licences/import", { body: { mode: "commit", format: "csv", content: csv } }));
  const both = await Promise.all([send(), send()]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409], "one import, one refusal");
  const later = await send();
  assert.equal(later.status, 409);
  assert.equal(await t.db.licenceInventory.count({ where: { variantId: v.id } }), 5);
  assert.equal(await t.db.licenceBatch.count(), 1, "no empty or duplicate batch");
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "licence.import" } }), 1);
  await noViolations("double submission");
});

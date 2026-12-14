// MANUAL FULFILMENT, ALWAYS, on real PostgreSQL through the real handlers. There is no automatic mode and no setting for one.
//   * Payment confirmation (a webhook, a capture, a redelivery, a job) records the money and nothing else: no key is selected, assigned or
//     delivered, and no licence email is sent. The order is paid and waits for staff.
//   * A staff member explicitly selects the key(s) for EVERY line and approves. The selection is validated and locked in the transaction.
//     An approval without a complete selection completes nothing. The staff member, keys and time are recorded.
//   * Welcome ("payment received") and delivery ("licence ready") emails are separate tracked outbox rows, each sent at most once.
// Provider-independent: the same settlement code serves Stripe and PayPal (their cases are in paypal.integration.ts).

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { buildAdminApi } from "../admin/api";
import { loadConfig } from "../commerce/config";
import { setLogSink } from "../logger";
import { releaseExpiredReservations } from "../repositories/licences";
import { REVIEW_HOLD_MS, settleProviderEvent } from "../repositories/payments";
import { inventoryViolations } from "../testing/invariants";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, CONSENT, createCustomer, createVariant, ENABLED_ENV, NOW, SITE, testDeps } from "../testing/fixtures";
import { buildHandlers } from "./handlers";

let t: TestDatabase;
before(async () => {
  t = await startTestDatabase();
  setLogSink(() => undefined);
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  await t.reset();
  await t.db.adminUser.create({ data: { id: "test-admin", email: "root@example.test", name: "Test Root", role: "super_admin", status: "active", passwordHash: "x" } });
});

const shop = () => buildHandlers(testDeps(t.db, { env: ENABLED_ENV }));
const admin = () => buildAdminApi(testDeps(t.db, { session: { kind: "admin", id: "test-admin", role: "super_admin" } }) as never);
const json = async (r: Response) => (await r.clone().json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
function req(method: string, path: string, o: { body?: unknown; as?: string; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { origin: SITE, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.as ? { "x-test-session": o.as } : {}), ...o.headers };
  return new Request(`${SITE}${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
}
async function importKeys(sku: string, keys: string[]) {
  const csv = ["product,license_key,region", ...keys.map((k) => `${sku},${k},`)].join("\n");
  assert.equal((await admin().licenceImport(req("POST", "/api/admin/licences/import", { body: { mode: "commit", format: "csv", content: csv } }))).status, 201);
}
const keyStates = async () => Object.fromEntries((await t.db.licenceInventory.groupBy({ by: ["status"], _count: true })).map((g) => [g.status, g._count]));
// the customer-facing messages; the team notification (team_new_order) is covered in manualFulfilment.integration.ts
const mails = async () => (await t.db.emailOutbox.findMany({ where: { template: { not: "team_new_order" } }, orderBy: { createdAt: "asc" } })).map((m) => m.template);
const orderRow = (id: string) => t.db.order.findUniqueOrThrow({ where: { id } });

/** A customer with a paid-for order, settled through the fake provider's signed event (the path a Stripe or PayPal webhook takes). */
async function paidOrder(quantity = 1) {
  const id = await createCustomer(t.db, `buyer${Math.random().toString(36).slice(2, 8)}@example.test`);
  const as = `customer:${id}`;
  const h = shop();
  await h.cartCreate(req("POST", "/api/cart", { as, body: {} }));
  await h.cartItemsPost(req("POST", "/api/cart/items", { as, body: { variantId: "test-k1", quantity } }));
  const o = await h.ordersPost(req("POST", "/api/orders", { as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: { "idempotency-key": `order-key-${id.slice(-12)}` } }));
  assert.equal(o.status, 201, JSON.stringify(await json(o)));
  const orderId = (await json(o)).order.id as string;
  const pay = await h.paymentsPost(req("POST", "/api/payments", { as, body: { orderId }, headers: { "idempotency-key": `pay-key-${id.slice(-12)}` } }));
  assert.equal(pay.status, 201);
  const providerPaymentId = new URL((await json(pay)).redirectUrl).searchParams.get("payment")!;
  const confirm = () => h.devFakePayment(req("POST", "/api/dev/fake-payment", { body: { providerPaymentId, outcome: "paid" } }));
  const items = await t.db.orderItem.findMany({ where: { orderId }, orderBy: { id: "asc" } });
  return { as, orderId, confirm, providerPaymentId, items };
}
/** POST /api/fulfilment: the staff approval. `keys` maps order item id -> inventory ids. */
const approve = (orderId: string, o: { as?: string; keys?: Record<string, string[]> } = {}) => shop().fulfilmentPost(req("POST", "/api/fulfilment", { as: o.as ?? "admin:test-admin", body: { orderId, ...(o.keys ? { keys: o.keys } : {}) } }));
const heldFor = (itemId: string) => t.db.licenceInventory.findMany({ where: { reservedForOrderItemId: itemId }, orderBy: { id: "asc" } });

async function setup(keys: number) {
  await createVariant(t.db, { key: "k1", sku: "K1-SKU", priceCents: 10_000 });
  await importKeys("K1-SKU", Array.from({ length: keys }, (_, i) => `K1-KEY-${i + 1}`));
}

// ---------- no automatic mode exists ----------

test("there is no fulfilment setting: FULFILMENT_MODE, with ANY value, keeps commerce closed so nobody believes automatic delivery exists", () => {
  assert.equal(loadConfig(ENABLED_ENV).enabled, true);
  assert.equal("fulfilmentMode" in loadConfig(ENABLED_ENV), false);
  for (const v of ["auto", "manual", "automatic", "1"]) {
    const c = loadConfig({ ...ENABLED_ENV, FULFILMENT_MODE: v });
    assert.equal(c.enabled, false, v);
    assert.ok(c.problems.some((p) => p.includes("FULFILMENT_MODE")), v);
  }
});

test("GUARD: only the administrator approval endpoint can assign a key; payment code, jobs, providers and every other module cannot", () => {
  const root = join(process.cwd(), "src");
  const files: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx|mts)$/.test(n) && !/\.(test|integration|load)\.ts$/.test(n)) files.push(p);
    }
  };
  walk(root);
  const rel = (p: string) => relative(process.cwd(), p).replace(/\\/g, "/");
  const callers = files.filter((f) => /\b(fulfilOrder|assignInTransaction)\b/.test(readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, ""))).map(rel).sort();
  // licences.ts defines them; testing/fixtures.ts is test-only (staffFulfil); handlers.ts is the approval endpoint. Nothing else may even name them.
  assert.deepEqual(callers, ["src/server/repositories/licences.ts", "src/server/services/handlers.ts", "src/server/testing/fixtures.ts"]);
  const handlers = readFileSync(join(process.cwd(), "src/server/services/handlers.ts"), "utf8");
  assert.equal((handlers.match(/\bfulfilOrder\(/g) ?? []).length, 1, "exactly one call in the handlers");
  assert.ok(handlers.indexOf("fulfilOrder(") > handlers.indexOf("fulfilmentPost:"), "and it is inside the approval endpoint");
  // The licence-report "replace" decision once picked a key itself (reserveInTransaction) and created the assignment directly, a second
  // automatic route the check above could not see. Now: ONLY licences.ts creates a LicenceAssignment, the report decision reaches it through the one
  // primitive that takes a key id a staff member named, and no module but the checkout (orders.ts), the reservation code and licences.ts may reserve keys.
  const code = (f: string) => readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  const creators = files.filter((f) => /\blicenceAssignment\s*\.\s*(create|createMany|upsert)\b|"LicenceAssignment"\s*\(|INSERT\s+INTO\s+"?LicenceAssignment/i.test(code(f))).map(rel).sort();
  assert.deepEqual(creators, ["src/server/repositories/licences.ts"], "only licences.ts creates a LicenceAssignment");
  const replacers = files.filter((f) => /\bassignChosenReplacementInTransaction\b/.test(code(f))).map(rel).sort();
  assert.deepEqual(replacers, ["src/server/repositories/licenceReports.ts", "src/server/repositories/licences.ts"]);
  const reservers = files.filter((f) => /\breserveInTransaction\b/.test(code(f))).map(rel).sort();
  assert.deepEqual(reservers, ["src/server/repositories/licences.ts", "src/server/repositories/orders.ts", "src/server/repositories/reservations.ts"], "no admin or report code reserves a key by itself");
  const reportCode = code(join(process.cwd(), "src/server/repositories/licenceReports.ts"));
  assert.ok(/replacementInventoryId/.test(reportCode) && !/reserveInTransaction|findFirst\(\{[^}]*status: "available"/.test(reportCode), "a replacement comes from the staff member's choice, never from a query for stock");
  for (const banned of ["autoFulfil", "FULFILMENT_MODE", "fulfilmentMode", "processEventAndFulfil"]) {
    const hits = files.filter((f) => readFileSync(f, "utf8").includes(banned)).map(rel);
    assert.ok(banned === "FULFILMENT_MODE" ? hits.every((h) => /config\.ts$|envCheck\.ts$/.test(h)) : hits.length === 0, `${banned}: ${hits.join(", ")}`);
  }
});

// ---------- payment confirmation does not select, assign or deliver ----------

test("a confirmed payment records the money and keeps the checkout hold, but selects and assigns NOTHING and sends no licence email", async () => {
  await setup(2);
  const o = await paidOrder();
  assert.equal((await o.confirm()).status, 200);

  const row = await orderRow(o.orderId);
  assert.deepEqual([row.status, row.paymentStatus, row.fulfilmentStatus], ["paid", "paid", "unfulfilled"], "paid, awaiting team review");
  assert.equal(await t.db.licenceAssignment.count(), 0, "no key is assigned to anyone");
  assert.deepEqual(await keyStates(), { available: 1, reserved: 1 }, "the checkout stock hold stays a hold; it is not delivered");
  assert.equal(await t.db.invoice.count(), 1, "the money is still invoiced");
  assert.deepEqual(await mails(), ["payment_received"], "the customer is told the payment arrived, never that a licence is ready");
  const held = await t.db.licenceInventory.findFirstOrThrow({ where: { status: "reserved" } });
  assert.ok(held.reservedUntil && held.reservedUntil.getTime() >= NOW.getTime() + REVIEW_HOLD_MS - 1000, "held for the review period, not the checkout's few minutes");
  assert.deepEqual(await inventoryViolations(t), []);
});

test("repeating the paid event (a webhook redelivery, or the browser and webhook racing) still assigns nothing and does not email twice", async () => {
  await setup(1);
  const o = await paidOrder();
  await Promise.all([o.confirm(), o.confirm(), o.confirm()]);
  for (let i = 0; i < 2; i++) assert.equal((await o.confirm()).status, 200);
  assert.deepEqual([(await orderRow(o.orderId)).fulfilmentStatus, await t.db.licenceAssignment.count()], ["unfulfilled", 0]);
  assert.deepEqual(await mails(), ["payment_received"]);
});

test("the settlement code cannot deliver: called directly it records the payment and reports 'awaiting_review', and no option changes that", async () => {
  await setup(1);
  const o = await paidOrder();
  const payment = await t.db.payment.findFirstOrThrow({ where: { orderId: o.orderId } });
  const event = { id: "evt-direct", type: "payment.paid" as const, providerPaymentId: payment.providerPaymentId!, amountCents: payment.amountCents, currency: payment.currency as "EUR" };
  const out = await settleProviderEvent(t.db, "fake", event, NOW);
  assert.equal(out.outcome, "applied");
  assert.equal(out.fulfilment, "awaiting_review");
  const again = await settleProviderEvent(t.db, "fake", event, NOW);
  assert.deepEqual([again.outcome, again.fulfilment], ["duplicate", "awaiting_review"]);
  assert.deepEqual([(await orderRow(o.orderId)).fulfilmentStatus, await t.db.licenceAssignment.count()], ["unfulfilled", 0]);
});

test("the expiry sweep cannot hand a paid order's held keys to someone else while it waits for review", async () => {
  await setup(1);
  const o = await paidOrder();
  await o.confirm();
  assert.equal(await releaseExpiredReservations(t.db, new Date(NOW.getTime() + 3 * 24 * 3_600_000)), 0, "three days on: a long weekend");
  assert.deepEqual(await keyStates(), { reserved: 1 });
  assert.equal(await releaseExpiredReservations(t.db, new Date(NOW.getTime() + REVIEW_HOLD_MS + 60_000)), 1, "an order nobody ever reviews does not lock stock forever");
});

// ---------- the approval: explicit selection ----------

test("only a signed-in administrator with licence permission can approve; a customer, a guest and the buyer themselves cannot", async () => {
  await setup(1);
  const o = await paidOrder();
  await o.confirm();
  const k = (await heldFor(o.items[0].id))[0].id;
  assert.equal((await approve(o.orderId, { as: o.as, keys: { [o.items[0].id]: [k] } })).status, 403, "the buyer cannot approve their own order");
  assert.equal((await approve(o.orderId, { as: "none", keys: { [o.items[0].id]: [k] } })).status, 401);
  assert.deepEqual([(await orderRow(o.orderId)).fulfilmentStatus, await t.db.licenceAssignment.count()], ["unfulfilled", 0]);
});

test("APPROVAL WITHOUT AN EXPLICIT KEY SELECTION COMPLETES NOTHING: no keys, empty keys, an empty line or a short list are all refused, and the held keys are not used by default", async () => {
  await setup(3);
  const o = await paidOrder(2);
  await o.confirm();
  const item = o.items[0];
  const held = await heldFor(item.id);
  assert.equal(held.length, 2, "two keys are held for the two units");
  const snapshot = async () => JSON.stringify(await t.db.licenceInventory.findMany({ orderBy: { id: "asc" }, select: { id: true, status: true, reservedForOrderItemId: true } }));
  const before = await snapshot();

  const cases: [string, Record<string, string[]> | undefined][] = [["no keys at all", undefined], ["an empty selection", {}], ["an empty list for the line", { [item.id]: [] }], ["one key for two units", { [item.id]: [held[0].id] }]];
  for (const [why, keys] of cases) {
    const res = await approve(o.orderId, keys ? { keys } : {});
    // Malformed (400: an empty list is not a selection) or refused (422); never a success.
    const body = await json(res);
    assert.ok(res.status === 400 || res.status === 422, `${why}: ${res.status} ${JSON.stringify(body)}`);
    assert.ok(["invalid_request", "invalid_choice"].includes(body.error.code), why);
  }
  assert.equal(await snapshot(), before, "nothing moved");
  assert.deepEqual([(await orderRow(o.orderId)).fulfilmentStatus, await t.db.licenceAssignment.count()], ["unfulfilled", 0]);
  assert.deepEqual(await mails(), ["payment_received"], "and no licence email");
});

test("a staff approval assigns exactly the selected key(s); staff, keys and time are recorded; 'licence ready' is a separate email sent once", async () => {
  await setup(3);
  const o = await paidOrder();
  await o.confirm();
  const item = o.items[0];
  const chosen = (await t.db.licenceInventory.findMany({ where: { status: "available" }, orderBy: { id: "desc" } }))[0].id; // NOT the held key: staff chose a different one
  const heldBefore = (await heldFor(item.id))[0].id;
  assert.notEqual(chosen, heldBefore);

  const done = await approve(o.orderId, { keys: { [item.id]: [chosen] } });
  assert.equal(done.status, 200, JSON.stringify(await json(done)));
  const row = await orderRow(o.orderId);
  assert.deepEqual([row.status, row.fulfilmentStatus], ["fulfilled", "fulfilled"]);
  const assignment = await t.db.licenceAssignment.findFirstOrThrow();
  assert.equal(assignment.inventoryId, chosen, "the key the staff member selected");
  assert.equal(assignment.assignedBy, "admin:test-admin", "who assigned it");
  assert.equal(assignment.assignedAt.getTime(), NOW.getTime(), "when");
  assert.equal((await t.db.licenceInventory.findUniqueOrThrow({ where: { id: heldBefore } })).status, "available", "the unselected held key returns to stock");
  const audit = await t.db.adminAuditLog.findMany({ where: { action: "order.fulfil" } });
  assert.equal(audit.length, 1);
  assert.deepEqual([audit[0].adminId, audit[0].adminEmail, audit[0].entityId], ["test-admin", "root@example.test", o.orderId]);
  const meta = audit[0].metadata as { keyIds: string[]; fulfilledAt: string };
  assert.deepEqual(meta.keyIds, [chosen]);
  assert.equal(meta.fulfilledAt, NOW.toISOString());
  assert.deepEqual(await mails(), ["payment_received", "licence_ready"], "welcome and delivery are separate tracked emails");

  const again = await approve(o.orderId, { keys: { [item.id]: [chosen] } });
  assert.equal(again.status, 200);
  assert.equal((await json(again)).already, true);
  assert.deepEqual([await t.db.licenceAssignment.count(), await mails(), await t.db.adminAuditLog.count({ where: { action: "order.fulfil" } })], [1, ["payment_received", "licence_ready"], 1], "no duplicate assignment, email or audit entry");
  assert.deepEqual(await inventoryViolations(t), []);
});

test("staff may select the key that was held for the order; that is an explicit choice like any other", async () => {
  await setup(2);
  const o = await paidOrder();
  await o.confirm();
  const k = (await heldFor(o.items[0].id))[0].id;
  assert.equal((await approve(o.orderId, { keys: { [o.items[0].id]: [k] } })).status, 200);
  assert.equal((await t.db.licenceAssignment.findFirstOrThrow()).inventoryId, k);
});

test("two administrators approving the same order at the same moment assign exactly one key and send exactly one licence email", async () => {
  await setup(3);
  const o = await paidOrder();
  await o.confirm();
  const k = (await heldFor(o.items[0].id))[0].id;
  const results = await Promise.all([1, 2, 3].map(() => approve(o.orderId, { keys: { [o.items[0].id]: [k] } })));
  for (const r of results) assert.equal(r.status, 200);
  assert.equal(await t.db.licenceAssignment.count(), 1);
  assert.equal((await mails()).filter((m) => m === "licence_ready").length, 1);
  assert.deepEqual(await inventoryViolations(t), []);
});

test("two orders approved at once with the SAME key: the key is locked, one assignment, the other approval is refused and untouched", async () => {
  await setup(3);
  const a = await paidOrder();
  const b = await paidOrder();
  await a.confirm();
  await b.confirm();
  const shared = (await t.db.licenceInventory.findMany({ where: { status: "available" } }))[0].id;
  const [ra, rb] = await Promise.all([approve(a.orderId, { keys: { [a.items[0].id]: [shared] } }), approve(b.orderId, { keys: { [b.items[0].id]: [shared] } })]);
  assert.deepEqual([ra.status, rb.status].sort(), [200, 422]);
  assert.equal(await t.db.licenceAssignment.count(), 1);
  assert.equal(await t.db.licenceAssignment.count({ where: { inventoryId: shared } }), 1);
  assert.deepEqual(await inventoryViolations(t), []);
});

test("a bad choice is refused whole and changes nothing: wrong product, someone else's held key, wrong count, duplicate, unknown, a line outside the order", async () => {
  await setup(3);
  await createVariant(t.db, { key: "k2", sku: "K2-SKU", priceCents: 5_000 });
  await importKeys("K2-SKU", ["K2-KEY-1"]);
  const o = await paidOrder();
  await o.confirm();
  const other = await paidOrder(); // another buyer holds a key of the same product (their payment is not even confirmed)
  const item = o.items[0];
  const theirs = (await heldFor(other.items[0].id))[0];
  const k2 = await t.db.licenceInventory.findFirstOrThrow({ where: { variant: { sku: "K2-SKU" } } });
  const mine = (await heldFor(item.id))[0];
  const snapshot = async () => JSON.stringify(await t.db.licenceInventory.findMany({ orderBy: { id: "asc" }, select: { id: true, status: true, reservedForOrderItemId: true } }));
  const before = await snapshot();
  const refusals: [string, Record<string, string[]>][] = [
    ["a different product", { [item.id]: [k2.id] }],
    ["another order's held key", { [item.id]: [theirs.id] }],
    ["the wrong count", { [item.id]: [mine.id, theirs.id] }],
    ["the same key twice", { [item.id]: [mine.id, mine.id] }],
    ["an unknown key", { [item.id]: ["cnotarealkeyid000000000000"] }],
    ["a line that is not part of this order", { cstrayitem00000000000000: [mine.id] }],
  ];
  for (const [why, keys] of refusals) {
    const res = await approve(o.orderId, { keys });
    assert.equal(res.status, 422, `${why}: ${res.status} ${JSON.stringify(await json(res))}`);
  }
  assert.equal(await snapshot(), before, "nothing moved");
  assert.deepEqual([(await orderRow(o.orderId)).fulfilmentStatus, await t.db.licenceAssignment.count()], ["unfulfilled", 0]);
  assert.equal((await approve(o.orderId, { keys: { [item.id]: [mine.id] } })).status, 200, "and a correct selection still works afterwards");
});

test("an unpaid order cannot be approved, even with a valid key selected: no key without confirmed payment", async () => {
  await setup(1);
  const id = await createCustomer(t.db, "unpaid@example.test");
  const as = `customer:${id}`;
  await shop().cartCreate(req("POST", "/api/cart", { as, body: {} }));
  await shop().cartItemsPost(req("POST", "/api/cart/items", { as, body: { variantId: "test-k1", quantity: 1 } }));
  const orderId = (await json(await shop().ordersPost(req("POST", "/api/orders", { as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: { "idempotency-key": "order-key-unpaid-1" } })))).order.id as string;
  const item = await t.db.orderItem.findFirstOrThrow({ where: { orderId } });
  const k = (await heldFor(item.id))[0].id;
  const res = await approve(orderId, { keys: { [item.id]: [k] } });
  assert.equal(res.status, 409);
  assert.equal(await t.db.licenceAssignment.count(), 0);
  assert.deepEqual(await keyStates(), { reserved: 1 });
});

// The Tresbizz order workflow on real PostgreSQL, through the real handlers, for products that have NO stored licence key:
//   customer pays -> team notification to the Sales mailbox + customer confirmation (no key) -> order waits -> staff deliver by hand and mark it fulfilled.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { buildAdminApi } from "../admin/api";
import { setLogSink } from "../logger";
import { buildHandlers } from "../services/handlers";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, CONSENT, createCustomer, createVariant, ENABLED_ENV, SITE, testDeps } from "../testing/fixtures";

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

const shop = (env: Record<string, string | undefined> = ENABLED_ENV) => buildHandlers(testDeps(t.db, { env }));
const admin = () => buildAdminApi(testDeps(t.db, { env: ENABLED_ENV }) as never);
const json = async (r: Response) => (await r.clone().json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
function req(method: string, path: string, o: { body?: unknown; as?: string; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { origin: SITE, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.as ? { "x-test-session": o.as } : {}), ...o.headers };
  return new Request(`${SITE}${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
}
const ctx = (id: string) => ({ params: Promise.resolve({ id }) }) as never;
const fulfilReq = (orderId: string, as: string | undefined, body: unknown) => req("POST", `/api/admin/orders/${orderId}/manual-fulfilment`, { as, body });
const manual = (orderId: string, body: unknown, as: string | undefined = "admin:test-admin") => admin().manualFulfilmentPost(fulfilReq(orderId, as, body), ctx(orderId));

/** A product with NO licence inventory at all (Tresbizz does not pre-load keys), bought and paid by a customer who typed `note`. */
async function paidOrder(o: { note?: string; quantity?: number; confirmTwice?: boolean } = {}) {
  await createVariant(t.db, { key: "w11", sku: "W11", name: "Windows 11 Professional", priceCents: 4800 });
  assert.equal(await t.db.licenceInventory.count(), 0, "the premise: no stored keys");
  const id = await createCustomer(t.db, "buyer@example.test");
  await t.db.customer.update({ where: { id }, data: { name: "Aisha Buyer" } });
  const as = `customer:${id}`;
  const h = shop();
  await h.cartCreate(req("POST", "/api/cart", { as, body: {} }));
  await h.cartItemsPost(req("POST", "/api/cart/items", { as, body: { variantId: "test-w11", quantity: o.quantity ?? 2 } }));
  const created = await h.ordersPost(req("POST", "/api/orders", { as, body: { billingAddress: ADDRESS, consent: CONSENT, ...(o.note ? { customerNote: o.note } : {}) }, headers: { "idempotency-key": "order-key-aaaa1111" } }));
  assert.equal(created.status, 201, JSON.stringify(await json(created)));
  const orderId = (await json(created)).order.id as string;
  return { orderId, as, h, pay: () => payOrder(h, as, orderId) };
}
async function payOrder(h: ReturnType<typeof shop>, as: string, orderId: string) {
  const pay = await h.paymentsPost(req("POST", "/api/payments", { as, body: { orderId }, headers: { "idempotency-key": "pay-key-aaaa1111" } }));
  assert.equal(pay.status, 201, JSON.stringify(await json(pay)));
  const providerPaymentId = new URL((await json(pay)).redirectUrl).searchParams.get("payment")!;
  const confirm = () => h.devFakePayment(req("POST", "/api/dev/fake-payment", { body: { providerPaymentId, outcome: "paid" } }));
  assert.equal((await confirm()).status, 200);
  return { confirmAgain: confirm };
}
const team = () => t.db.emailOutbox.findMany({ where: { template: "team_new_order" } });
const orderRow = (id: string) => t.db.order.findUniqueOrThrow({ where: { id } });

test("a successful purchase creates the order and the customer's note is stored for staff", async () => {
  const { orderId } = await paidOrder({ note: "Please deliver to accounts@buyer.example. Need activation help." });
  const o = await orderRow(orderId);
  assert.equal(o.customerNote, "Please deliver to accounts@buyer.example. Need activation help.");
  assert.deepEqual([o.status, o.paymentStatus, o.fulfilmentStatus], ["pending", "unpaid", "unfulfilled"]);
});

test("payment confirmation notifies Sales@tresbizztech.com with everything the team needs, and does NOT fulfil the order", async () => {
  const { orderId, pay } = await paidOrder({ note: "Needs activation help" });
  await pay();
  const o = await orderRow(orderId);
  assert.deepEqual([o.status, o.paymentStatus, o.fulfilmentStatus], ["paid", "paid", "unfulfilled"], "paid, but never auto-fulfilled");
  assert.equal(o.fulfilledAt, null);
  assert.equal(await t.db.licenceAssignment.count(), 0, "no licence was assigned or delivered");

  const mails = await team();
  assert.equal(mails.length, 1);
  const m = mails[0];
  assert.equal(m.toEmail, "sales@tresbizztech.com", "stored lower-cased; the address is Sales@tresbizztech.com");
  assert.equal(m.orderId, orderId);
  for (const needle of [orderId, o.orderNumber, "Aisha Buyer", "buyer@example.test", "Windows 11 Professional", "x 2", "EUR", String(o.totalCents / 100).replace(/\.0$/, ""), "Payment status: paid", "Needs activation help", "Order date (UTC):", "/admin/orders/" + orderId]) {
    assert.ok(m.textBody.includes(needle), `the team email should contain ${needle}`);
  }
  assert.ok(m.subject.includes(o.orderNumber) && /awaiting manual fulfilment/i.test(m.subject));
});

test("the customer gets a separate confirmation with order and payment details and NO licence key", async () => {
  const { orderId, pay } = await paidOrder();
  await pay();
  const all = await t.db.emailOutbox.findMany({ orderBy: { createdAt: "asc" } });
  assert.deepEqual(all.map((m) => m.template).sort(), ["payment_received", "team_new_order"]);
  const c = all.find((m) => m.template === "payment_received")!;
  assert.equal(c.toEmail, "buyer@example.test");
  assert.notEqual(c.id, all.find((m) => m.template === "team_new_order")!.id, "customer and team messages are separate rows");
  assert.ok(c.textBody.includes("Windows 11 Professional") && c.textBody.includes("Payment: Paid") && /invoice/i.test(c.textBody));
  assert.ok(/INV-\d{4}-\d+/.test(c.textBody), "names the system-generated invoice number");
  assert.equal(/[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}/.test(c.textBody + (c.htmlBody ?? "")), false, "no licence key");
  assert.equal(await t.db.invoice.count({ where: { orderId } }), 1);
  assert.equal(c.textBody.includes("Customer requirements"), false, "the team's template is not the customer's");
});

test("a retried payment webhook does not notify the team twice", async () => {
  const { pay } = await paidOrder();
  const { confirmAgain } = await pay();
  assert.equal((await confirmAgain()).status, 200);
  assert.equal((await confirmAgain()).status, 200);
  assert.equal((await team()).length, 1);
  assert.equal(await t.db.emailOutbox.count({ where: { template: "payment_received" } }), 1);
});

test("an unpaid order sends the team nothing", async () => {
  await paidOrder();
  assert.equal((await team()).length, 0);
});

test("ORDER_NOTIFY_EMAIL can redirect the team notification; an invalid value falls back to the Sales address", async () => {
  const prev = process.env.ORDER_NOTIFY_EMAIL;
  try {
    process.env.ORDER_NOTIFY_EMAIL = "not an address";
    const { pay } = await paidOrder();
    await pay();
    assert.equal((await team())[0].toEmail, "sales@tresbizztech.com");
  } finally {
    if (prev === undefined) delete process.env.ORDER_NOTIFY_EMAIL;
    else process.env.ORDER_NOTIFY_EMAIL = prev;
  }
});

test("the checkout note is validated: control characters and over-long text are refused, nothing is created", async () => {
  await createVariant(t.db, { key: "w11", sku: "W11", priceCents: 4800 });
  const id = await createCustomer(t.db, "buyer@example.test");
  const as = `customer:${id}`;
  const h = shop();
  await h.cartCreate(req("POST", "/api/cart", { as, body: {} }));
  await h.cartItemsPost(req("POST", "/api/cart/items", { as, body: { variantId: "test-w11", quantity: 1 } }));
  for (const note of ["bad\u0000note", "x".repeat(1001), 42]) {
    const r = await h.ordersPost(req("POST", "/api/orders", { as, body: { billingAddress: ADDRESS, consent: CONSENT, customerNote: note }, headers: { "idempotency-key": "order-key-bbbb2222" } }));
    assert.equal(r.status, 400, String(note).slice(0, 10));
  }
  assert.equal(await t.db.order.count(), 0);
});

test("only an authorised administrator can mark an order fulfilled; everyone else is refused and nothing changes", async () => {
  const { orderId, pay } = await paidOrder();
  await pay();
  const body = { action: "fulfil", confirm: true, activationRequired: false };
  for (const as of [undefined, "none", `customer:${(await t.db.customer.findFirstOrThrow()).id}`]) {
    const r = await admin().manualFulfilmentPost(fulfilReq(orderId, as, body), ctx(orderId)); // no default session: `as` is used as given
    assert.ok([401, 403].includes(r.status), `as ${as}: ${r.status}`);
  }
  const o = await orderRow(orderId);
  assert.deepEqual([o.status, o.fulfilmentStatus, o.fulfilledAt], ["paid", "unfulfilled", null]);
});

test("staff deliver by hand: note and activation recorded, order fulfilled, audited, idempotent; no key is stored or emailed; the customer is told once", async () => {
  const { orderId, pay } = await paidOrder();
  await pay();
  const before = await t.db.emailOutbox.count();

  const saved = await manual(orderId, { action: "note", note: "Supplier ticket 123", activationRequired: true });
  assert.equal(saved.status, 200, JSON.stringify(await json(saved)));
  assert.equal((await orderRow(orderId)).fulfilmentStatus, "unfulfilled", "saving a note does not fulfil");

  const started = await manual(orderId, { action: "processing" });
  assert.equal(started.status, 200, JSON.stringify(await json(started)));
  assert.deepEqual([(await orderRow(orderId)).status, (await orderRow(orderId)).fulfilmentStatus], ["processing", "processing"]);

  const done = await manual(orderId, { action: "fulfil", confirm: true, activationRequired: true, note: "Key emailed, activated by phone" });
  assert.equal(done.status, 200, JSON.stringify(await json(done)));
  const o = await orderRow(orderId);
  assert.deepEqual([o.status, o.paymentStatus, o.fulfilmentStatus, o.activationRequired, o.fulfilledBy], ["fulfilled", "paid", "fulfilled", true, "admin:test-admin"]);
  assert.equal(o.fulfilmentNote, "Key emailed, activated by phone");
  assert.ok(o.fulfilledAt instanceof Date);
  assert.equal(await t.db.licenceAssignment.count(), 0);
  const sent = await t.db.emailOutbox.findMany({ where: { template: "order_fulfilled" } });
  assert.equal(sent.length, 1, "marking fulfilled queues exactly one customer notification");
  assert.equal(sent[0].toEmail, "buyer@example.test");
  assert.equal(await t.db.emailOutbox.count(), before + 1, "and nothing else");
  assert.equal(/[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}/.test(sent[0].textBody + (sent[0].htmlBody ?? "")), false, "the notification carries no licence key");

  const again = await manual(orderId, { action: "fulfil", confirm: true, activationRequired: true });
  assert.equal(again.status, 200);
  assert.equal((await json(again)).data.already, true);
  assert.equal(await t.db.emailOutbox.count({ where: { template: "order_fulfilled" } }), 1, "a repeated fulfil does not notify the customer again");
  const audit = await t.db.adminAuditLog.findMany({ where: { entityId: orderId }, orderBy: { createdAt: "asc" }, select: { action: true, adminEmail: true } });
  assert.deepEqual(audit.map((a) => a.action), ["order.fulfilment_note", "order.processing", "order.fulfil_manual"]);
  assert.ok(audit.every((a) => a.adminEmail === "root@example.test"));
  const ev = await t.db.fulfilmentEvent.findMany({ where: { orderId } });
  assert.deepEqual(ev.map((e) => e.type), ["order_fulfilled"]);
});

test("fulfilling needs the delivery confirmation AND an explicit activation answer", async () => {
  const { orderId, pay } = await paidOrder();
  await pay();
  for (const body of [{ action: "fulfil", activationRequired: false }, { action: "fulfil", confirm: true }, { action: "fulfil", confirm: true, activationRequired: "no" }, { action: "bogus" }, { action: "fulfil", confirm: true, activationRequired: false, extra: 1 }]) {
    assert.equal((await manual(orderId, body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await orderRow(orderId)).fulfilmentStatus, "unfulfilled");
});

test("an unpaid order cannot be fulfilled", async () => {
  const { orderId } = await paidOrder();
  const r = await manual(orderId, { action: "fulfil", confirm: true, activationRequired: false });
  assert.equal(r.status, 409);
  assert.equal((await orderRow(orderId)).fulfilmentStatus, "unfulfilled");
});

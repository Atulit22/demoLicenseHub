// GET /api/customer/export on real PostgreSQL: the signed-in customer's own data, nothing of anybody else's, no licence key, no secret,
// no staff-only content; refused to anonymous and administrator sessions; rate-limited. Synthetic data only.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { buildAdminApi } from "../admin/api";
import { createFakePaymentProvider } from "../commerce/providers/fake";
import { setLogSink } from "../logger";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, CONSENT, createCustomer, createVariant, ENABLED_ENV, staffFulfil, SITE, testDeps } from "../testing/fixtures";
import { buildAuthHandlers } from "./authHandlers";
import { buildHandlers } from "./handlers";

const fake = createFakePaymentProvider({ webhookSecret: ENABLED_ENV.PAYMENT_WEBHOOK_SECRET });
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
  await t.db.adminUser.create({ data: { id: "test-admin", email: "root@example.test", name: "Root", role: "super_admin", status: "active", passwordHash: "x" } });
});

const json = async (r: Response) => (await r.clone().json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (params: Record<string, string>) => ({ params: Promise.resolve(params) });
function req(method: string, path: string, o: { body?: unknown; as?: string; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { origin: SITE, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.as ? { "x-test-session": o.as } : {}), ...o.headers };
  return new Request(`${SITE}${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
}
const shop = () => buildHandlers(testDeps(t.db));
const auth = () => buildAuthHandlers(testDeps(t.db));
const admin = () => buildAdminApi(testDeps(t.db, { session: { kind: "admin", id: "test-admin", role: "super_admin" } }) as never);
const exportAs = (as: string) => auth().dataExportGet(req("GET", "/api/customer/export", { as }));

async function paidOrderFor(email: string, n: number) {
  const id = await createCustomer(t.db, email);
  const as = `customer:${id}`;
  await shop().cartCreate(req("POST", "/api/cart", { as, body: {} }));
  await shop().cartItemsPost(req("POST", "/api/cart/items", { as, body: { variantId: "test-exp", quantity: 1 } }));
  const ordered = await shop().ordersPost(req("POST", "/api/orders", { as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: { "idempotency-key": `export-order-${n}-key` } }));
  assert.equal(ordered.status, 201, JSON.stringify(await json(ordered)));
  const orderId = (await json(ordered)).order.id as string;
  assert.equal((await shop().paymentsPost(req("POST", "/api/payments", { as, body: { orderId }, headers: { "idempotency-key": `export-pay-${n}-key` } }))).status, 201);
  const p = await t.db.payment.findFirstOrThrow({ where: { orderId } });
  const signed = fake.signEvent({ id: `evt-exp-${n}`, type: "payment.paid", providerPaymentId: p.providerPaymentId!, amountCents: p.amountCents, currency: p.currency });
  assert.equal((await shop().webhook(new Request(`${SITE}/api/payments/webhook/fake`, { method: "POST", headers: signed.headers, body: signed.rawBody }), ctx({ provider: "fake" }))).status, 200);
  assert.equal((await staffFulfil(t.db, orderId)).ok, true); // payment never delivers; staff select the key
  const a = await t.db.licenceAssignment.findFirstOrThrow({ where: { orderItem: { orderId } } });
  assert.equal((await shop().licenceReveal(req("POST", `/api/orders/${orderId}/licences/${a.id}/reveal`, { as, body: {} }), ctx({ id: orderId, assignmentId: a.id }))).status, 200);
  return { id, as, orderId, payment: p };
}

test("the export holds the customer's own data, nobody else's, and no key, secret or staff-only content", async () => {
  await createVariant(t.db, { key: "exp", sku: "EXP-SKU" });
  const csv = ["product,license_key,region", "EXP-SKU,EXPORT-SECRET-KEY-AAAA1,", "EXP-SKU,EXPORT-SECRET-KEY-BBBB2,"].join("\n");
  assert.equal((await admin().licenceImport(req("POST", "/api/admin/licences/import", { body: { mode: "commit", format: "csv", content: csv } }))).status, 201);
  const alice = await paidOrderFor("alice@example.test", 1);
  const bob = await paidOrderFor("bob@example.test", 2);
  const ticket = await t.db.supportTicket.create({ data: { number: "T-EXP-1", customerId: alice.id, orderId: alice.orderId, subject: "Help", category: "order", status: "open" } });
  await t.db.supportMessage.create({ data: { ticketId: ticket.id, author: "customer", authorName: "Alice", body: "My question", createdAt: new Date(Date.now() - 3000) } });
  await t.db.supportMessage.create({ data: { ticketId: ticket.id, author: "staff", authorName: "Support", body: "STAFF-ONLY internal note", internal: true, createdAt: new Date(Date.now() - 2000) } });
  await t.db.supportMessage.create({ data: { ticketId: ticket.id, author: "staff", authorName: "Support", body: "Our answer", createdAt: new Date(Date.now() - 1000) } });

  const res = await exportAs(alice.as);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-disposition") ?? "", /^attachment; filename="tresbizz-data-\d{4}-\d{2}-\d{2}\.json"$/);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const text = await res.text();
  const data = JSON.parse(text);
  const aliceOrder = await t.db.order.findUniqueOrThrow({ where: { id: alice.orderId } });
  const bobOrder = await t.db.order.findUniqueOrThrow({ where: { id: bob.orderId } });

  assert.equal(data.customer.email, "alice@example.test");
  assert.deepEqual(data.orders.map((o: { orderNumber: string }) => o.orderNumber), [aliceOrder.orderNumber]);
  assert.equal(text.includes(bobOrder.orderNumber) || text.includes("bob@example.test"), false, "nothing of another customer");
  assert.equal(data.orders[0].items[0].licences.length, 1);
  assert.equal(data.orders[0].items[0].licences[0].status, "delivered");
  assert.ok(data.orders[0].invoice.number);
  assert.equal(data.orders[0].payments[0].status, "paid");
  assert.deepEqual(data.supportTickets[0].messages.map((m: { body: string }) => m.body), ["My question", "Our answer"]);
  assert.ok(data.licenceAccess.some((l: { action: string; orderNumber: string }) => l.action === "reveal" && l.orderNumber === aliceOrder.orderNumber));

  for (const forbidden of ["EXPORT-SECRET-KEY", "STAFF-ONLY", "passwordHash", "tokenHash", "keyCiphertext", "keyFingerprint", "consentIpHash", "idempotencyKey", "providerPaymentId", alice.payment.providerPaymentId!, "test-admin", "\"actor\""]) {
    assert.equal(text.includes(forbidden), false, `the export must not contain ${forbidden}`);
  }
});

test("only a signed-in customer may export, and only a few times per hour", async () => {
  const id = await createCustomer(t.db, "carol@example.test");
  assert.equal((await auth().dataExportGet(req("GET", "/api/customer/export", { as: "none" }))).status, 401);
  assert.equal((await auth().dataExportGet(req("GET", "/api/customer/export", { as: "admin:test-admin" }))).status, 403);
  const statuses: number[] = [];
  for (let i = 0; i < 6; i++) statuses.push((await exportAs(`customer:${id}`)).status);
  assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429]);
});

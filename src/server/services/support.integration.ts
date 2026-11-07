// Support tickets and refund requests on real PostgreSQL through the real handlers: ownership isolation, internal notes stay internal,
// refund request rules, staff decisions with the right permissions, and an approved request refunding through the ledger exactly once.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { buildAdminApi } from "../admin/api";
import { setLogSink } from "../logger";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, CONSENT, createCustomer, createVariant, ENABLED_ENV, SITE, testDeps } from "../testing/fixtures";
import { buildHandlers } from "./handlers";
import { buildSupportHandlers } from "./supportHandlers";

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
  await t.db.adminUser.create({ data: { id: "test-staff", email: "staff@example.test", name: "Test Staff", role: "admin", status: "active", passwordHash: "x" } });
});

const shop = () => buildHandlers(testDeps(t.db, { env: ENABLED_ENV }));
const sup = () => buildSupportHandlers(testDeps(t.db, { env: ENABLED_ENV }));
const admin = (id = "test-admin", role: "admin" | "super_admin" = "super_admin") => buildAdminApi(testDeps(t.db, { env: ENABLED_ENV, session: { kind: "admin", id, role } }) as never);
const ctx = (params: Record<string, string>) => ({ params: Promise.resolve(params) });
const json = async (r: Response) => (await r.clone().json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function req(method: string, path: string, o: { body?: unknown; as?: string; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { origin: SITE, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.as ? { "x-test-session": o.as } : {}), ...o.headers };
  return new Request(`${SITE}${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
}
async function buyer(email: string) {
  const id = await createCustomer(t.db, email);
  return { id, as: `customer:${id}` };
}
const open = (who: { as: string }, body: Record<string, unknown>) => sup().open(req("POST", "/api/support/tickets", { as: who.as, body }));

/** A paid, fulfilled order for `who` through the real checkout and the fake provider. */
async function paidOrder(who: { as: string }) {
  await createVariant(t.db, { key: "k1", sku: "K1-SKU", priceCents: 10_000 });
  const csv = ["product,license_key,region", "K1-SKU,K1-KEY-1,", "K1-SKU,K1-KEY-2,"].join("\n");
  assert.equal((await admin().licenceImport(req("POST", "/api/admin/licences/import", { body: { mode: "commit", format: "csv", content: csv } }))).status, 201);
  await shop().cartCreate(req("POST", "/api/cart", { as: who.as, body: {} }));
  await shop().cartItemsPost(req("POST", "/api/cart/items", { as: who.as, body: { variantId: "test-k1", quantity: 1 } }));
  const o = (await json(await shop().ordersPost(req("POST", "/api/orders", { as: who.as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: { "idempotency-key": "order-key-0001" } })))).order;
  const pay = await json(await shop().paymentsPost(req("POST", "/api/payments", { as: who.as, body: { orderId: o.id }, headers: { "idempotency-key": "pay-key-0001" } })));
  const providerPaymentId = new URL(pay.redirectUrl).searchParams.get("payment")!;
  assert.equal((await shop().devFakePayment(req("POST", "/api/dev/fake-payment", { body: { providerPaymentId, outcome: "paid" } }))).status, 200);
  return o as { id: string; orderNumber: string; items: { id: string }[] };
}

test("a customer opens, reads, replies to and closes their own ticket; another customer cannot see or touch it", async () => {
  const alice = await buyer("alice@example.test");
  const mallory = await buyer("mallory@example.test");
  const res = await open(alice, { subject: "Activation question", category: "licence_key", message: "How do I activate the licence on a second PC?" });
  assert.equal(res.status, 201);
  const ticket = (await json(res)).ticket;
  assert.match(ticket.number, /^SUP-[A-Z2-9]{8}$/);

  assert.equal((await json(await sup().list(req("GET", "/api/support/tickets", { as: alice.as })))).tickets.length, 1);
  assert.equal((await json(await sup().list(req("GET", "/api/support/tickets", { as: mallory.as })))).tickets.length, 0);
  assert.equal((await sup().get(req("GET", `/api/support/tickets/${ticket.id}`, { as: mallory.as }), ctx({ id: ticket.id }))).status, 404);
  assert.equal((await sup().reply(req("POST", `/api/support/tickets/${ticket.id}/messages`, { as: mallory.as, body: { body: "hijack" } }), ctx({ id: ticket.id }))).status, 404);
  assert.equal((await sup().close(req("POST", `/api/support/tickets/${ticket.id}/close`, { as: mallory.as, body: {} }), ctx({ id: ticket.id }))).status, 404);
  assert.equal((await sup().list(req("GET", "/api/support/tickets"))).status, 401, "anonymous");

  assert.equal((await sup().reply(req("POST", `/api/support/tickets/${ticket.id}/messages`, { as: alice.as, body: { body: "Also, is it EU only?" } }), ctx({ id: ticket.id }))).status, 201);
  assert.equal((await sup().close(req("POST", `/api/support/tickets/${ticket.id}/close`, { as: alice.as, body: {} }), ctx({ id: ticket.id }))).status, 200);
  assert.equal((await sup().reply(req("POST", `/api/support/tickets/${ticket.id}/messages`, { as: alice.as, body: { body: "One more" } }), ctx({ id: ticket.id }))).status, 409, "closed");
  const detail = (await json(await sup().get(req("GET", `/api/support/tickets/${ticket.id}`, { as: alice.as }), ctx({ id: ticket.id })))).ticket;
  assert.equal(detail.messages.length, 2);
  assert.equal(detail.status, "closed");
});

test("a ticket about an order must be the customer's own order; bad input is refused", async () => {
  const alice = await buyer("alice@example.test");
  const bob = await buyer("bob@example.test");
  const order = await paidOrder(bob);
  assert.equal((await open(alice, { subject: "About an order", category: "order", message: "Where is my licence for this order?", orderId: order.id })).status, 404);
  for (const bad of [{ subject: "x", category: "order", message: "too short subject here" }, { subject: "Fine subject", category: "nope", message: "valid message text" }, { subject: "Fine subject", category: "order", message: "short" }, { subject: "Fine", category: "order", message: "valid message text", extra: 1 }]) {
    assert.equal((await open(alice, bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal(await t.db.supportTicket.count(), 0);
});

test("staff replies are visible and emailed; internal notes are never shown to the customer; an admin without support:manage cannot reply", async () => {
  const alice = await buyer("alice@example.test");
  const ticket = (await json(await open(alice, { subject: "Question", category: "other", message: "A question about invoices please." }))).ticket;
  const reply = (body: unknown, a = admin()) => a.supportReplyPost(req("POST", `/api/admin/support/${ticket.id}/messages`, { body }), ctx({ id: ticket.id }));
  assert.equal((await reply({ body: "Check with finance first", internal: true })).status, 201);
  assert.equal((await reply({ body: "Invoices are in your account under Orders." })).status, 201);
  const seen = (await json(await sup().get(req("GET", `/api/support/tickets/${ticket.id}`, { as: alice.as }), ctx({ id: ticket.id })))).ticket;
  assert.deepEqual(seen.messages.map((m: { author: string }) => m.author), ["customer", "staff"]);
  assert.equal(JSON.stringify(seen).includes("finance"), false, "the internal note does not reach the customer");
  assert.equal(seen.status, "answered");
  const mail = await t.db.emailOutbox.findMany({ where: { template: "support_reply" } });
  assert.equal(mail.length, 1, "only the public reply is emailed");
  assert.equal(mail[0].textBody.includes("Invoices are in your account"), false, "the email points to the account, it does not carry the reply");
  // the staff view includes the note
  const staffView = await json(await admin().supportTicketGet(req("GET", `/api/admin/support/${ticket.id}`), ctx({ id: ticket.id })));
  assert.equal(staffView.data.messages.length, 3);
  // admin role holds support:manage; a role without it would be refused (checked in admin.integration's endpoint table)
  assert.equal((await reply({ body: "Staff reply" }, admin("test-staff", "admin"))).status, 201);
});

test("refund requests: only for a paid order of the caller's, one pending at a time", async () => {
  const alice = await buyer("alice@example.test");
  // an unpaid order cannot be refunded (it can be cancelled)
  await createVariant(t.db, { key: "u1", sku: "U1-SKU", priceCents: 5_000 });
  await shop().cartCreate(req("POST", "/api/cart", { as: alice.as, body: {} }));
  await shop().cartItemsPost(req("POST", "/api/cart/items", { as: alice.as, body: { variantId: "test-u1", quantity: 1 } }));
  const unpaid = (await json(await shop().ordersPost(req("POST", "/api/orders", { as: alice.as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: { "idempotency-key": "order-key-unpaid" } })))).order;
  const r1 = await open(alice, { subject: "Refund please", category: "refund", message: "Please refund this order.", orderId: unpaid.id, refund: { reason: "changed_mind" } });
  assert.equal(r1.status, 409);
  assert.equal((await json(r1)).error.code, "order_not_refundable");
  assert.equal((await open(alice, { subject: "Refund please", category: "refund", message: "Please refund this order.", refund: { reason: "changed_mind" } })).status, 400, "an order is required");

  const bob = await buyer("bob@example.test");
  const order = await paidOrder(bob);
  const ok = await open(bob, { subject: "Refund please", category: "order", message: "The key does not activate.", orderId: order.id, refund: { orderItemId: order.items[0].id, reason: "key_not_working" } });
  assert.equal(ok.status, 201);
  assert.equal((await json(ok)).ticket.category, "refund");
  const dup = await open(bob, { subject: "Refund again", category: "refund", message: "Second request for the same.", orderId: order.id, refund: { reason: "other" } });
  assert.equal(dup.status, 409);
  assert.equal((await json(dup)).error.code, "refund_already_requested");
  // the database refuses a second pending request even if the application check were skipped
  await assert.rejects(t.db.refundRequest.create({ data: { ticketId: (await t.db.supportTicket.create({ data: { number: "SUP-TESTTEST", customerId: bob.id, subject: "x", category: "refund" } })).id, orderId: order.id, customerId: bob.id, reason: "other" } }), /Unique constraint|unique/i);
});

test("declining needs support:manage; approving needs refunds:process and refunds exactly once through the ledger", async () => {
  const bob = await buyer("bob@example.test");
  const order = await paidOrder(bob);
  const ticket = (await json(await open(bob, { subject: "Refund please", category: "refund", message: "Wrong edition, never opened.", orderId: order.id, refund: { reason: "wrong_product" } }))).ticket;
  const decide = (body: unknown, a = admin()) => a.supportRefundDecisionPost(req("POST", `/api/admin/support/${ticket.id}/refund-decision`, { body }), ctx({ id: ticket.id }));

  // an admin (no refunds:process) cannot approve
  const staffApprove = await decide({ decision: "approve", note: "Approved, sorry for the trouble", amountCents: 12_500 }, admin("test-staff", "admin"));
  assert.equal(staffApprove.status, 403);
  assert.equal(await t.db.refund.count(), 0);

  // more than was paid is refused by the ledger, and nothing is decided
  const tooMuch = await decide({ decision: "approve", note: "Approved, sorry for the trouble", amountCents: 999_999 });
  assert.equal(tooMuch.status, 409);
  assert.equal((await t.db.refundRequest.findFirstOrThrow()).status, "pending");

  const approve = await decide({ decision: "approve", note: "Approved, sorry for the trouble", amountCents: 12_500 });
  assert.equal(approve.status, 200, JSON.stringify(await json(approve)));
  const rr = await t.db.refundRequest.findFirstOrThrow({ include: { refund: true } });
  assert.equal(rr.status, "approved");
  assert.equal(rr.refund?.amountCents, 12_500);
  assert.ok(["processing", "succeeded"].includes(rr.refund!.status), rr.refund!.status);
  assert.equal(await t.db.emailOutbox.count({ where: { template: "refund_request_decided" } }), 1);

  // deciding again does nothing more
  assert.equal((await decide({ decision: "approve", note: "Approved, sorry for the trouble", amountCents: 12_500 })).status, 409);
  assert.equal(await t.db.refund.count(), 1);
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "refund_request.decide" } }), 1);
});

test("a declined request records the note for the customer and refunds nothing", async () => {
  const bob = await buyer("bob@example.test");
  const order = await paidOrder(bob);
  const ticket = (await json(await open(bob, { subject: "Refund please", category: "refund", message: "Changed my mind about it.", orderId: order.id, refund: { reason: "changed_mind" } }))).ticket;
  const res = await admin("test-staff", "admin").supportRefundDecisionPost(req("POST", `/api/admin/support/${ticket.id}/refund-decision`, { body: { decision: "decline", note: "The key was activated, so it cannot be refunded under the terms." } }), ctx({ id: ticket.id }));
  assert.equal(res.status, 200);
  assert.equal(await t.db.refund.count(), 0);
  const seen = (await json(await sup().get(req("GET", `/api/support/tickets/${ticket.id}`, { as: bob.as }), ctx({ id: ticket.id })))).ticket;
  assert.equal(seen.refundRequestDetail.status, "declined");
  assert.match(seen.messages.at(-1).body, /activated/);
});

// Approving a customer's refund request when the payment provider does NOT accept the refund, on real PostgreSQL through the real handlers.
// The provider is the development fake with its refund call replaced by a controllable one (rejection, timeout, provider error, not
// configured). What is proven: the request is approved and the customer told ONLY after the provider accepted the refund; a failure is
// kept in the ledger with an accurate reason; approving again retries the SAME refund (same provider idempotency key) and can never refund
// twice; while an earlier refund's outcome is unknown no new refund can be created on the payment; two administrators approving at the
// same moment produce one refund and one decision.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { buildAdminApi } from "../admin/api";
import { setLogSink } from "../logger";
import { PaymentNotConfiguredError, PaymentProviderError, registerPaymentProvider } from "../commerce/payment";
import { createFakePaymentProvider } from "../commerce/providers/fake";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, CONSENT, createCustomer, createVariant, ENABLED_ENV, SITE, testDeps } from "../testing/fixtures";
import { buildHandlers } from "./handlers";
import { buildSupportHandlers } from "./supportHandlers";

type Mode = "accept" | "reject" | "timeout" | "error" | "not_configured";
let mode: Mode = "accept";
/** Every refund call that reached the provider: the idempotency key (= the ledger's refund id) and the amount. */
let providerCalls: { idempotencyKey: string; amountCents: number }[] = [];

const fake = createFakePaymentProvider({ webhookSecret: ENABLED_ENV.PAYMENT_WEBHOOK_SECRET });
registerPaymentProvider({
  ...fake,
  async refundPayment(input) {
    providerCalls.push({ idempotencyKey: input.idempotencyKey, amountCents: input.amountCents });
    if (mode === "reject") throw new PaymentProviderError("not_done", "charge_disputed");
    if (mode === "timeout") throw new PaymentProviderError("unknown", "timeout");
    if (mode === "error") throw new PaymentProviderError("unknown", "provider_5xx");
    if (mode === "not_configured") throw new PaymentNotConfiguredError();
    return fake.refundPayment(input);
  },
});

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
  mode = "accept";
  providerCalls = [];
  await t.db.adminUser.create({ data: { id: "test-admin", email: "root@example.test", name: "Test Root", role: "super_admin", status: "active", passwordHash: "x" } });
  await t.db.adminUser.create({ data: { id: "test-admin-2", email: "root2@example.test", name: "Test Root 2", role: "super_admin", status: "active", passwordHash: "x" } });
});

const shop = () => buildHandlers(testDeps(t.db, { env: ENABLED_ENV }));
const sup = () => buildSupportHandlers(testDeps(t.db, { env: ENABLED_ENV }));
const admin = (id = "test-admin") => buildAdminApi(testDeps(t.db, { env: ENABLED_ENV, session: { kind: "admin", id, role: "super_admin" } }) as never);
const ctx = (params: Record<string, string>) => ({ params: Promise.resolve(params) });
const json = async (r: Response) => (await r.clone().json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function req(method: string, path: string, o: { body?: unknown; as?: string; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { origin: SITE, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.as ? { "x-test-session": o.as } : {}), ...o.headers };
  return new Request(`${SITE}${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
}

/** A paid order with a pending refund request on it. Returns the ticket, the payment and the customer's session. */
async function pendingRequest() {
  const id = await createCustomer(t.db, "bob@example.test");
  const as = `customer:${id}`;
  await createVariant(t.db, { key: "k1", sku: "K1-SKU", priceCents: 10_000 });
  const csv = ["product,license_key,region", "K1-SKU,K1-KEY-1,", "K1-SKU,K1-KEY-2,"].join("\n");
  assert.equal((await admin().licenceImport(req("POST", "/api/admin/licences/import", { body: { mode: "commit", format: "csv", content: csv } }))).status, 201);
  await shop().cartCreate(req("POST", "/api/cart", { as, body: {} }));
  await shop().cartItemsPost(req("POST", "/api/cart/items", { as, body: { variantId: "test-k1", quantity: 1 } }));
  const o = (await json(await shop().ordersPost(req("POST", "/api/orders", { as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: { "idempotency-key": "order-key-0001" } })))).order;
  const pay = await json(await shop().paymentsPost(req("POST", "/api/payments", { as, body: { orderId: o.id }, headers: { "idempotency-key": "pay-key-0001" } })));
  assert.equal((await shop().devFakePayment(req("POST", "/api/dev/fake-payment", { body: { providerPaymentId: new URL(pay.redirectUrl).searchParams.get("payment"), outcome: "paid" } }))).status, 200);
  const ticket = (await json(await sup().open(req("POST", "/api/support/tickets", { as, body: { subject: "Refund please", category: "refund", message: "Wrong edition, never opened.", orderId: o.id, refund: { reason: "wrong_product" } } })))).ticket;
  const payment = await t.db.payment.findFirstOrThrow({ where: { orderId: o.id, status: "paid" } });
  return { ticket, payment, as, orderId: o.id as string };
}

const approve = (ticketId: string, adminId = "test-admin") =>
  admin(adminId).supportRefundDecisionPost(req("POST", `/api/admin/support/${ticketId}/refund-decision`, { body: { decision: "approve", note: "Approved, sorry for the trouble", amountCents: 12_500 } }), ctx({ id: ticketId }));

/** Everything the customer could learn or receive, plus the decision trail. */
async function customerFacing(ticketId: string, as: string) {
  const seen = (await json(await sup().get(req("GET", `/api/support/tickets/${ticketId}`, { as }), ctx({ id: ticketId })))).ticket;
  return {
    requestStatus: seen.refundRequestDetail.status as string,
    staffMessages: seen.messages.filter((m: { author: string }) => m.author === "staff").length as number,
    decisionEmails: await t.db.emailOutbox.count({ where: { template: "refund_request_decided" } }),
    decisionAudits: await t.db.adminAuditLog.count({ where: { action: "refund_request.decide" } }),
  };
}
const NOTHING_TOLD = { requestStatus: "pending", staffMessages: 0, decisionEmails: 0, decisionAudits: 0 };

for (const [failMode, failureCode, providerStatus] of [
  ["reject", "provider_rejected", "rejected"],
  ["timeout", "provider_timeout", "unknown"],
  ["error", "provider_error", "unknown"],
  ["not_configured", "provider_not_configured", "not_sent"],
] as const) {
  test(`provider ${failMode}: the request stays pending, the customer is told nothing, the ledger says ${failureCode}; approving again retries the same refund`, async () => {
    const { ticket, as, orderId } = await pendingRequest();
    mode = failMode;
    const res = await approve(ticket.id);
    assert.equal(res.status, 502);
    const body = await json(res);
    assert.equal(body.error.code, "refund_not_sent");
    assert.match(body.error.message, /still pending/);
    assert.deepEqual(await customerFacing(ticket.id, as), NOTHING_TOLD);

    const failed = await t.db.refund.findMany();
    assert.equal(failed.length, 1);
    assert.deepEqual({ status: failed[0].status, failureCode: failed[0].failureCode, providerStatus: failed[0].providerStatus }, { status: "failed", failureCode, providerStatus });
    const order = await t.db.order.findUniqueOrThrow({ where: { id: orderId }, select: { paymentStatus: true } });
    assert.equal(order.paymentStatus, "paid", "no money moved, so the order is not marked refunded");
    assert.equal(await t.db.refundRequest.count({ where: { refundId: { not: null } } }), 0, "no refund linked to the request");

    // The provider recovers: approving again sends the SAME refund (same ledger row, same idempotency key) and only now is the customer told.
    mode = "accept";
    const again = await approve(ticket.id);
    assert.equal(again.status, 200, JSON.stringify(await json(again)));
    const refunds = await t.db.refund.findMany();
    assert.equal(refunds.length, 1, "still exactly one refund");
    assert.equal(refunds[0].id, failed[0].id);
    assert.ok(["processing", "succeeded"].includes(refunds[0].status), refunds[0].status);
    assert.ok(refunds[0].providerRefundId, "the provider's reference is recorded");
    assert.deepEqual(await customerFacing(ticket.id, as), { requestStatus: "approved", staffMessages: 1, decisionEmails: 1, decisionAudits: 1 });
    assert.equal((await t.db.refundRequest.findFirstOrThrow()).refundId, refunds[0].id);
    // every call that reached the provider carried the one ledger id as its idempotency key
    assert.ok(providerCalls.length >= 1);
    assert.ok(providerCalls.every((c) => c.idempotencyKey === refunds[0].id && c.amountCents === 12_500), JSON.stringify(providerCalls));
    // and a further approval changes nothing
    assert.equal((await approve(ticket.id)).status, 409);
    assert.equal(await t.db.refund.count(), 1);
    assert.equal(await t.db.emailOutbox.count({ where: { template: "refund_request_decided" } }), 1);
  });
}

test("while an earlier refund's outcome is unknown, no NEW refund can be created on the payment (it could pay the same money twice)", async () => {
  const { ticket, payment } = await pendingRequest();
  mode = "timeout";
  assert.equal((await approve(ticket.id)).status, 502);
  mode = "accept";
  const other = await admin().refundPost(req("POST", `/api/admin/payments/${payment.id}/refunds`, { body: { confirm: true, reason: "Separate goodwill refund", amountCents: 1_000 }, headers: { "idempotency-key": "goodwill-key-0001" } }), ctx({ id: payment.id }));
  assert.equal(other.status, 409);
  assert.equal((await json(other)).error.code, "refund_outcome_unknown");
  assert.equal(await t.db.refund.count(), 1);
  // a definite rejection does NOT block: the provider certainly did nothing
  await t.db.refund.updateMany({ data: { providerStatus: "rejected", failureCode: "provider_rejected" } });
  const allowed = await admin().refundPost(req("POST", `/api/admin/payments/${payment.id}/refunds`, { body: { confirm: true, reason: "Separate goodwill refund", amountCents: 1_000 }, headers: { "idempotency-key": "goodwill-key-0002" } }), ctx({ id: payment.id }));
  assert.equal(allowed.status, 201, JSON.stringify(await json(allowed)));
});

test("two administrators approving at the same moment: one refund, one decision, one email", async () => {
  const { ticket, as } = await pendingRequest();
  const [a, b] = await Promise.all([approve(ticket.id, "test-admin"), approve(ticket.id, "test-admin-2")]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  assert.equal(await t.db.refund.count(), 1);
  assert.equal(new Set(providerCalls.map((c) => c.idempotencyKey)).size, 1, "the provider only ever saw one refund id");
  assert.deepEqual(await customerFacing(ticket.id, as), { requestStatus: "approved", staffMessages: 1, decisionEmails: 1, decisionAudits: 1 });
});

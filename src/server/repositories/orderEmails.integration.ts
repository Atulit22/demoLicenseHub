// The separate customer-email stages of a manually fulfilled order, on real PostgreSQL through the real handlers:
//   payment confirmed -> (automatic receipt) -> staff send the welcome email -> staff select the key and approve -> licence email.
// Each stage is its own outbox row with its own status, timestamps, retries and audit record, and none of them depends on another.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { buildAdminApi } from "../admin/api";
import { setLogSink } from "../logger";
import { buildHandlers } from "../services/handlers";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, CONSENT, createCustomer, createVariant, ENABLED_ENV, NOW, SITE, staffChoice, testDeps } from "../testing/fixtures";
import { backoffMs, claimDue, markFailed, markSent, MAX_ATTEMPTS } from "./emailOutbox";
import { getOrderEmailStages, sendWelcomeEmail } from "./orderEmails";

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
const admin = () => buildAdminApi(testDeps(t.db, { env: ENABLED_ENV }) as never);
const adminReq = (path: string, as: string | undefined, body: unknown) =>
  new Request(`${SITE}${path}`, { method: "POST", headers: { origin: SITE, "content-type": "application/json", ...(as ? { "x-test-session": as } : {}) }, body: JSON.stringify(body) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) }) as never;
const welcome = (orderId: string, as: string | undefined = "admin:test-admin", body: unknown = { confirm: true, reason: "Order reviewed" }) =>
  admin().welcomeEmailPost(adminReq(`/api/admin/orders/${orderId}/welcome-email`, as, body), ctx(orderId));
const json = async (r: Response) => (await r.clone().json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
function req(method: string, path: string, o: { body?: unknown; as?: string; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { origin: SITE, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.as ? { "x-test-session": o.as } : {}), ...o.headers };
  return new Request(`${SITE}${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
}
// the customer-facing messages; the team notification (team_new_order) is covered in manualFulfilment.integration.ts
const templates = async () => (await t.db.emailOutbox.findMany({ where: { template: { not: "team_new_order" } }, orderBy: { createdAt: "asc" } })).map((m) => m.template);
const stage = async (orderId: string, template: string) => (await getOrderEmailStages(t.db, orderId)).find((s) => s.template === template)!;
const actor = { adminId: "test-admin", adminEmail: "root@example.test", correlationId: null };

async function importKeys(sku: string, keys: string[]) {
  const csv = ["product,license_key,region", ...keys.map((k) => `${sku},${k},`)].join("\n");
  const res = await admin().licenceImport(adminReq("/api/admin/licences/import", "admin:test-admin", { mode: "commit", format: "csv", content: csv }));
  assert.equal(res.status, 201, JSON.stringify(await json(res)));
}
async function stock(keys: number) {
  await createVariant(t.db, { key: "k1", sku: "K1" });
  await importKeys("K1", Array.from({ length: keys }, (_, i) => `WLCM${i}-AAAAA-BBBBB-CCCC${i}`));
}
/** Stock `keys` keys and settle a paid order the way a provider's signed event does: awaiting staff review, nothing assigned. */
async function paidOrder(keys = 2) {
  await stock(keys);
  const id = await createCustomer(t.db, `buyer${Math.random().toString(36).slice(2, 8)}@example.test`);
  const as = `customer:${id}`;
  const h = shop();
  await h.cartCreate(req("POST", "/api/cart", { as, body: {} }));
  await h.cartItemsPost(req("POST", "/api/cart/items", { as, body: { variantId: "test-k1", quantity: 1 } }));
  const o = await h.ordersPost(req("POST", "/api/orders", { as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: { "idempotency-key": `order-key-${id.slice(-12)}` } }));
  assert.equal(o.status, 201, JSON.stringify(await json(o)));
  const orderId = (await json(o)).order.id as string;
  const pay = await h.paymentsPost(req("POST", "/api/payments", { as, body: { orderId }, headers: { "idempotency-key": `pay-key-${id.slice(-12)}` } }));
  assert.equal(pay.status, 201);
  const providerPaymentId = new URL((await json(pay)).redirectUrl).searchParams.get("payment")!;
  const paid = await h.devFakePayment(req("POST", "/api/dev/fake-payment", { body: { providerPaymentId, outcome: "paid" } }));
  assert.equal(paid.status, 200);
  return { orderId, as };
}
const approve = async (orderId: string) =>
  shop().fulfilmentPost(req("POST", "/api/fulfilment", { as: "admin:test-admin", body: { orderId, keys: await staffChoice(t.db, orderId) } }));

test("payment confirmation queues only the automatic receipt: no welcome email, no licence email, no key", async () => {
  const { orderId } = await paidOrder();
  assert.deepEqual(await templates(), ["payment_received"]);
  assert.equal((await stage(orderId, "payment_received")).status, "pending");
  assert.equal((await stage(orderId, "welcome")).status, "not_sent");
  assert.equal((await stage(orderId, "licence_ready")).status, "not_sent");
  assert.equal(await t.db.licenceAssignment.count(), 0);
});

test("the full sequence: receipt, staff welcome, staff key choice and approval, licence email: each a separate, tracked stage", async () => {
  const { orderId } = await paidOrder();

  const w = await welcome(orderId);
  assert.equal(w.status, 200, JSON.stringify(await json(w)));
  assert.deepEqual(await templates(), ["payment_received", "welcome"]);
  assert.equal(await t.db.licenceAssignment.count(), 0, "a welcome email never assigns a key");
  assert.equal((await stage(orderId, "licence_ready")).status, "not_sent");

  const a = await approve(orderId);
  assert.equal(a.status, 200, JSON.stringify(await json(a)));
  assert.deepEqual(await templates(), ["payment_received", "welcome", "licence_ready"]);
  assert.equal(await t.db.licenceAssignment.count(), 1);

  const stages = (await getOrderEmailStages(t.db, orderId)).filter((s) => ["payment_received", "welcome", "licence_ready"].includes(s.template)); // the customer key-flow stages; team and manual-fulfilment stages are tested elsewhere
  assert.deepEqual(stages.map((s) => [s.template, s.status]), [["payment_received", "pending"], ["welcome", "pending"], ["licence_ready", "pending"]]);
  assert.equal(new Set(stages.map((s) => s.outboxId)).size, 3, "three independent outbox rows");
  assert.ok(stages.every((s) => s.queuedAt instanceof Date && s.sentAt === null));

  // The audit trail names who sent the welcome email and who approved the order.
  const audit = await t.db.adminAuditLog.findMany({ where: { entityId: orderId }, orderBy: { createdAt: "asc" }, select: { action: true, adminId: true, adminEmail: true, metadata: true } });
  assert.deepEqual(audit.map((x) => x.action), ["order.welcome_email", "order.fulfil"]);
  assert.ok(audit.every((x) => x.adminId === "test-admin" && x.adminEmail === "root@example.test"));
  assert.equal((audit[0].metadata as { reason: string }).reason, "Order reviewed");
});

test("welcoming twice queues one message and one audit record, from any number of double clicks or staff", async () => {
  const { orderId } = await paidOrder();
  const results = await Promise.all([welcome(orderId), welcome(orderId), welcome(orderId)]);
  assert.deepEqual(results.map((r) => r.status), [200, 200, 200]);
  const bodies = await Promise.all(results.map(json));
  assert.equal(bodies.filter((b) => b.data.already === false).length, 1, "exactly one request queued it");
  assert.equal(await t.db.emailOutbox.count({ where: { template: "welcome" } }), 1);
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "order.welcome_email" } }), 1);
});

test("each stage is tracked independently: a failing welcome email leaves the licence email, and vice versa, untouched", async () => {
  const { orderId } = await paidOrder();
  assert.equal((await welcome(orderId)).status, 200);
  assert.equal((await approve(orderId)).status, 200);

  const claimed = await claimDue(t.db, NOW, 10);
  assert.equal(claimed.length, 4, "receipt, team notification, welcome and licence email");
  const w = claimed.find((c) => c.template === "welcome")!;
  const l = claimed.find((c) => c.template === "licence_ready")!;
  const p = claimed.find((c) => c.template === "payment_received")!;
  await markSent(t.db, l.id, "msg-licence", NOW);
  await markSent(t.db, p.id, "msg-receipt", NOW);
  assert.equal(await markFailed(t.db, w.id, w.attempts, "SmtpError: connection refused", NOW), "retry");

  const stages = await getOrderEmailStages(t.db, orderId);
  const by = Object.fromEntries(stages.map((s) => [s.template, s]));
  assert.equal(by.licence_ready.status, "sent");
  assert.deepEqual(by.licence_ready.sentAt, NOW);
  assert.equal(by.welcome.status, "pending", "the failed welcome email waits for its retry");
  assert.equal(by.welcome.attempts, 1);
  assert.equal(by.welcome.sentAt, null);
  assert.deepEqual(by.welcome.nextAttemptAt, new Date(NOW.getTime() + backoffMs(1)));
  // The stage view never exposes the recipient, the body or the provider's error text.
  assert.equal(JSON.stringify(stages).includes("connection refused"), false);
  assert.equal(JSON.stringify(stages).includes("@example.test"), false);

  // The retry delivers the welcome email without queueing a second one and without touching the licence email.
  const again = await claimDue(t.db, new Date(NOW.getTime() + backoffMs(1)), 10);
  assert.deepEqual(again.map((c) => c.template), ["welcome"]);
  await markSent(t.db, again[0].id, "msg-welcome", new Date(NOW.getTime() + backoffMs(1)));
  assert.equal((await stage(orderId, "welcome")).status, "sent");
  assert.equal(await t.db.emailOutbox.count({ where: { template: "licence_ready" } }), 1);
});

test("a welcome email that died is sent again through the audited outbox retry, never as a second message", async () => {
  const { orderId } = await paidOrder();
  assert.equal((await welcome(orderId)).status, 200);
  let now = NOW;
  for (let i = 1; i <= MAX_ATTEMPTS; i++) {
    const [m] = (await claimDue(t.db, now, 10)).filter((c) => c.template === "welcome");
    assert.equal(await markFailed(t.db, m.id, m.attempts, "SmtpError: down", now), i === MAX_ATTEMPTS ? "dead" : "retry");
    now = new Date(now.getTime() + backoffMs(i) + 1);
  }
  const dead = await stage(orderId, "welcome");
  assert.equal(dead.status, "dead");
  assert.ok(dead.outboxId);

  // Asking to welcome again changes nothing: the dead message is the welcome stage, and it has its own retry.
  assert.equal((await json(await welcome(orderId))).data.already, true);
  assert.equal(await t.db.emailOutbox.count({ where: { template: "welcome" } }), 1);

  const retry = await admin().emailRetryPost(adminReq(`/api/admin/email-outbox/${dead.outboxId}/retry`, "admin:test-admin", { confirm: true, reason: "Mail provider fixed" }), ctx(dead.outboxId!));
  assert.equal(retry.status, 200, JSON.stringify(await json(retry)));
  assert.equal((await stage(orderId, "welcome")).status, "pending");
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "email.retry", entityId: dead.outboxId! } }), 1);
});

test("only a paid order can be welcomed; an unpaid, unknown or malformed request queues nothing", async () => {
  const unpaid = await createCustomer(t.db, "unpaid@example.test");
  await stock(1);
  const h = shop();
  const as = `customer:${unpaid}`;
  await h.cartCreate(req("POST", "/api/cart", { as, body: {} }));
  await h.cartItemsPost(req("POST", "/api/cart/items", { as, body: { variantId: "test-k1", quantity: 1 } }));
  const o = await h.ordersPost(req("POST", "/api/orders", { as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: { "idempotency-key": "order-key-unpaid-0001" } }));
  const orderId = (await json(o)).order.id as string;

  const res = await welcome(orderId);
  assert.equal(res.status, 409);
  assert.equal(await t.db.emailOutbox.count({ where: { template: "welcome" } }), 0);
  assert.equal((await welcome("does-not-exist-0000000000")).status, 404);
  assert.equal((await welcome(orderId, "admin:test-admin", { confirm: true })).status, 400, "a reason is required");
  assert.equal((await welcome(orderId, "admin:test-admin", { confirm: false, reason: "no" })).status, 400);
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "order.welcome_email" } }), 0);
});

test("the welcome action is staff-only: anonymous and customer callers are refused and nothing is queued", async () => {
  const { orderId, as } = await paidOrder();
  assert.equal((await welcome(orderId, "none")).status, 401);
  assert.equal((await welcome(orderId, as)).status, 403);
  assert.deepEqual(await templates(), ["payment_received"]);
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "order.welcome_email" } }), 0);
});

test("sendWelcomeEmail called directly: audit and message are one transaction, and nothing is assigned", async () => {
  const { orderId } = await paidOrder();
  const out = await sendWelcomeEmail(t.db, actor, orderId, "Order reviewed", NOW, SITE);
  assert.ok(out.ok && !out.already && out.stage.status === "pending");
  const mail = await t.db.emailOutbox.findFirstOrThrow({ where: { template: "welcome" } });
  assert.equal(mail.dedupeKey, `welcome:${orderId}`);
  assert.equal(mail.orderId, orderId);
  assert.equal(/WLCM\d-AAAAA-BBBBB|[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}/.test(mail.textBody + (mail.htmlBody ?? "")), false, "no key ever appears in an email");
  assert.equal(await t.db.licenceAssignment.count(), 0);
});

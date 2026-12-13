// Refunds and disputes that Tresbizz did not make: detection, an operator record, and a refund hold, through the real handlers on a real,
// throw-away PostgreSQL (src/server/testing/testdb.ts: its own temp data directory, a free port, the real migration files; it never reads
// DATABASE_URL). Stripe is STUBBED at fetch: no network, no keys, no real events. This proves Tresbizz's behaviour against Stripe's documented
// shapes; it is NOT a Stripe test-mode verification (docs/PAYMENTS-STRIPE.md, "Stripe test-mode verification plan").
//
// Throughout: nothing here may change an order, a payment, a licence or the refund ledger because of an external event (`snapshot`).

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { buildAdminApi } from "../admin/api";
import { describeConfig } from "../admin/config";
import { createStripeProvider } from "../commerce/providers/stripe";
import { setLogSink } from "../logger";
import { claimDue, markFailed, markSent, MAX_ATTEMPTS } from "../repositories/emailOutbox";
import { executeRefund, requestRefund } from "../repositories/refunds";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, CONSENT, createCustomer, createVariant, ENABLED_ENV, staffFulfil, NOW, SITE, testDeps } from "../testing/fixtures";
import { buildHandlers } from "./handlers";

const WHSEC = "whsec_cases_test";
type Env = Record<string, string | undefined>;
const ENV: Env = { ...ENABLED_ENV, PAYMENT_PROVIDER: "stripe", PAYMENT_SECRET_KEY: "sk_test_cases", PAYMENT_WEBHOOK_SECRET: WHSEC };
const OPS_ENV: Env = { ...ENV, OPS_ALERT_EMAIL: "ops@example.test, Ops2@example.test" };
const PI = "pi_test_1";

let t: TestDatabase;
const realFetch = globalThis.fetch;

/** What the stubbed Stripe "knows" and how it misbehaves. Reset before every test. */
const world = {
  refunds: {} as Record<string, Record<string, unknown>>,
  disputes: {} as Record<string, Record<string, unknown>>,
  charges: {} as Record<string, Record<string, unknown>>,
  sessionsByIntent: {} as Record<string, Record<string, unknown>[]>,
  pageSize: 100,
  fail: null as null | "timeout" | "http500" | "forbidden" | "endless",
  refundMode: "pending" as "pending" | "succeeded" | "rejected" | "timeout",
  refundPosts: 0,
  lookups: [] as string[],
};
let seq = 0;

before(async () => {
  t = await startTestDatabase();
  setLogSink(() => undefined);
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  await t.reset();
  await t.sql(`DROP TRIGGER IF EXISTS fail_case_write ON "ProviderCase"; DROP FUNCTION IF EXISTS fail_case_write()`);
  await t.db.adminUser.create({ data: { id: "test-admin", email: "root@example.test", name: "Test Root", role: "super_admin", status: "active", passwordHash: "x" } });
  await t.db.adminUser.create({ data: { id: "plain-admin", email: "plain@example.test", name: "Plain", role: "admin", status: "active", passwordHash: "x" } });
  Object.assign(world, { refunds: {}, disputes: {}, charges: {}, sessionsByIntent: {}, pageSize: 100, fail: null, refundMode: "pending", refundPosts: 0, lookups: [] });
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (!u.startsWith("https://api.stripe.com/v1")) return realFetch(url, init);
    const path = u.slice("https://api.stripe.com/v1".length);
    const method = init?.method ?? "GET";
    const reading = /^\/(refunds\/|disputes\/|charges\/|checkout\/sessions\?payment_intent=)/.test(path);
    if (reading) {
      world.lookups.push(path);
      if (world.fail === "timeout") throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
      if (world.fail === "http500") return Response.json({ error: { code: "api_error" } }, { status: 500 });
      if (world.fail === "forbidden") return Response.json({ error: { code: "secret_key_required" } }, { status: 403 });
    }
    const one = (table: Record<string, Record<string, unknown>>) => {
      const o = table[decodeURIComponent(path.split("/")[2].split("?")[0])];
      return o ? Response.json(o) : Response.json({ error: { code: "resource_missing" } }, { status: 404 });
    };
    if (path.startsWith("/refunds/")) return one(world.refunds);
    if (path.startsWith("/disputes/")) return one(world.disputes);
    if (path.startsWith("/charges/")) return one(world.charges);
    if (path.startsWith("/checkout/sessions?payment_intent=")) {
      const q = new URLSearchParams(path.split("?")[1]);
      if (world.fail === "endless") return Response.json({ object: "list", has_more: true, data: [{ id: `cs_x_${++seq}`, payment_intent: q.get("payment_intent"), amount_total: 1, currency: "eur" }] });
      const all = world.sessionsByIntent[q.get("payment_intent")!] ?? [];
      const after = q.get("starting_after");
      const start = after ? all.findIndex((s) => s.id === after) + 1 : 0;
      const data = all.slice(start, start + world.pageSize);
      return Response.json({ object: "list", data, has_more: start + data.length < all.length });
    }
    if (path.startsWith("/checkout/sessions/")) return Response.json({ id: decodeURIComponent(path.split("/")[3]), object: "checkout.session", status: "complete", payment_status: "paid", amount_total: 12_500, currency: "eur", payment_intent: PI });
    if (path.startsWith("/refunds?")) return Response.json({ data: [] }); // the ledger's "does Stripe already hold this refund" lookup
    if (path === "/refunds" && method === "POST") {
      world.refundPosts++;
      if (world.refundMode === "timeout") throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
      if (world.refundMode === "rejected") return Response.json({ error: { code: "charge_already_refunded" } }, { status: 400 });
      return Response.json({ id: `re_lh_${++seq}`, status: world.refundMode });
    }
    if (path === "/checkout/sessions" && method === "POST") {
      const key = (init!.headers as Record<string, string>)["Idempotency-Key"];
      return Response.json({ id: `cs_test_${key}`, url: `https://checkout.stripe.com/c/pay/cs_test_${key}` });
    }
    return Response.json({ error: { code: "resource_missing" } }, { status: 404 });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

// ---------- helpers ----------

const json = async (r: Response) => (await r.clone().json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (params: Record<string, string>) => ({ params: Promise.resolve(params) });
function req(method: string, path: string, o: { body?: unknown; as?: string; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { origin: SITE, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.as ? { "x-test-session": o.as } : {}), ...o.headers };
  return new Request(`${SITE}${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
}
const shop = (env: Env = ENV, now?: Date) => buildHandlers(testDeps(t.db, { env, ...(now ? { now } : {}) }));
const admin = (o: { id?: string; role?: "admin" | "super_admin"; env?: Env } = {}) => buildAdminApi(testDeps(t.db, { session: { kind: "admin", id: o.id ?? "test-admin", role: o.role ?? "super_admin" }, env: o.env ?? ENV }) as never);

function signed(event: unknown, o: { secret?: string; t?: number } = {}) {
  const raw = JSON.stringify(event);
  const ts = o.t ?? Math.floor(Date.now() / 1000);
  return { raw, sig: `t=${ts},v1=${createHmac("sha256", o.secret ?? WHSEC).update(`${ts}.${raw}`).digest("hex")}` };
}
function deliver(event: unknown, o: { env?: Env; now?: Date; secret?: string; t?: number; header?: string | null; body?: string } = {}) {
  const s = signed(event, o);
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (o.header !== null) headers["stripe-signature"] = o.header ?? s.sig;
  return shop(o.env ?? ENV, o.now).webhook(new Request(`${SITE}/api/payments/webhook/stripe`, { method: "POST", headers, body: o.body ?? s.raw }), ctx({ provider: "stripe" }));
}

const refundEvt = (id: string, type = "refund.created", over: Record<string, unknown> = {}) => ({ id: `evt_${++seq}`, type, livemode: false, data: { object: { id, object: "refund", amount: 1, status: "pending", metadata: {}, ...over } } });
const disputeEvt = (id: string, type = "charge.dispute.created", over: Record<string, unknown> = {}) => ({ id: `evt_${++seq}`, type, livemode: false, data: { object: { id, object: "dispute", ...over } } });
const setRefund = (id: string, over: Record<string, unknown> = {}) => (world.refunds[id] = { id, object: "refund", amount: 12_500, currency: "eur", status: "succeeded", charge: "ch_1", payment_intent: PI, metadata: {}, ...over });
const setDispute = (id: string, over: Record<string, unknown> = {}) => (world.disputes[id] = { id, object: "dispute", amount: 12_500, currency: "eur", status: "needs_response", charge: "ch_1", payment_intent: PI, reason: "fraudulent", evidence_details: { due_by: 1_893_456_000 }, livemode: false, ...over });

/** A paid, fulfilled Stripe order, and Stripe's listing of its checkout (what `resolveActivity` will find). */
async function paidOrder(sku = "K1", intent = PI) {
  await createVariant(t.db, { key: sku.toLowerCase(), sku: `${sku}-SKU`, priceCents: 10_000 });
  const csv = ["product,license_key,region", `${sku}-SKU,${sku}-KEY-1,`].join("\n");
  assert.equal((await admin().licenceImport(req("POST", "/api/admin/licences/import", { body: { mode: "commit", format: "csv", content: csv } }))).status, 201);
  const customerId = await createCustomer(t.db, `${sku.toLowerCase()}@example.test`);
  const as = `customer:${customerId}`;
  await shop().cartCreate(req("POST", "/api/cart", { as, body: {} }));
  await shop().cartItemsPost(req("POST", "/api/cart/items", { as, body: { variantId: `test-${sku.toLowerCase()}`, quantity: 1 } }));
  const order = (await json(await shop().ordersPost(req("POST", "/api/orders", { as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: { "idempotency-key": "order-key-0001" } })))).order;
  assert.equal((await shop().paymentsPost(req("POST", "/api/payments", { as, body: { orderId: order.id }, headers: { "idempotency-key": "pay-key-0001" } }))).status, 201);
  const payment = await t.db.payment.findFirstOrThrow({ where: { orderId: order.id } });
  const cs = payment.providerPaymentId!;
  const evt = { id: `evt_paid_${sku}`, type: "checkout.session.completed", data: { object: { id: cs, object: "checkout.session", amount_total: payment.amountCents, currency: "eur", status: "complete", payment_status: "paid", metadata: { orderId: order.id, paymentId: payment.id } } } };
  assert.equal((await deliver(evt)).status, 200);
  (world.sessionsByIntent[intent] ??= []).push({ id: cs, object: "checkout.session", payment_intent: intent, amount_total: payment.amountCents, currency: "eur" });
  // Payment never delivers: a person selects the key and approves (the subject of these tests is what happens AFTER delivery).
  assert.equal((await staffFulfil(t.db, order.id)).ok, true);
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: order.id } })).status, "fulfilled");
  return { order, payment: await t.db.payment.findUniqueOrThrow({ where: { id: payment.id } }), cs, customerEmail: `${sku.toLowerCase()}@example.test` };
}

/** Everything an external event must leave alone. */
async function snapshot() {
  return JSON.stringify({
    orders: await t.db.order.findMany({ select: { id: true, status: true, paymentStatus: true, fulfilmentStatus: true }, orderBy: { id: "asc" } }),
    payments: await t.db.payment.findMany({ select: { id: true, status: true }, orderBy: { id: "asc" } }),
    refunds: await t.db.refund.findMany({ select: { id: true, status: true, amountCents: true }, orderBy: { id: "asc" } }),
    keys: await t.db.licenceInventory.findMany({ select: { id: true, status: true }, orderBy: { id: "asc" } }),
    assignments: await t.db.licenceAssignment.findMany({ select: { id: true, revokedAt: true }, orderBy: { id: "asc" } }),
    customerMail: await t.db.emailOutbox.count({ where: { template: { not: "provider_case_alert" } } }),
  });
}
const cases = () => t.db.providerCase.findMany({ orderBy: { createdAt: "asc" } });
const caseExceptions = () => t.db.opsException.findMany({ where: { type: { startsWith: "provider_" } }, orderBy: { createdAt: "asc" } });
const refundAs = (paymentId: string, amountCents: number, key = `refund-key-${++seq}-xxxx`, a = admin()) =>
  a.refundPost(req("POST", `/api/admin/payments/${paymentId}/refunds`, { body: { confirm: true, reason: "Customer request", amountCents }, headers: { "idempotency-key": key } }), ctx({ id: paymentId }));
const release = (id: string, reason = "Checked Stripe and the ledger", a = admin()) => a.providerCaseReleasePost(req("POST", `/api/admin/provider-cases/${id}/release`, { body: { confirm: true, reason } }), ctx({ id }));
const stripeProvider = () => createStripeProvider({ secretKey: "sk_test_cases", webhookSecret: WHSEC });
const actor = { adminId: "test-admin", adminEmail: "root@example.test", correlationId: "corr-0001" };

// ---------- verification, duplicates, concurrency ----------

test("signatures: a missing, wrong, tampered or stale signature is refused BEFORE anything is read or looked up", async () => {
  await paidOrder();
  setRefund("re_ext_1");
  const evt = refundEvt("re_ext_1");
  const before = await snapshot();
  const good = signed(evt);
  for (const [label, res] of [
    ["missing header", await deliver(evt, { header: null })],
    ["wrong secret", await deliver(evt, { secret: "whsec_other" })],
    ["tampered body", await deliver(evt, { body: good.raw.replace("re_ext_1", "re_ext_2"), header: good.sig })],
    ["stale timestamp", await deliver(evt, { t: Math.floor(Date.now() / 1000) - 3600 })],
    ["malformed header", await deliver(evt, { header: "v1=abc" })],
  ] as const) {
    assert.equal(res.status, 400, label);
    assert.equal((await json(res)).error.code, "invalid_signature", label);
  }
  assert.deepEqual(world.lookups, [], "no provider lookup for an unverified event");
  assert.equal(await t.db.providerCase.count(), 0);
  assert.equal(await snapshot(), before);
});

test("a verified external full refund: ONE case holds the payment, one critical exception, and NOTHING else changes", async () => {
  const { order, payment } = await paidOrder();
  setRefund("re_ext_1");
  const before = await snapshot();
  const res = await deliver(refundEvt("re_ext_1"));
  assert.equal(res.status, 200, JSON.stringify(await json(res)));
  const body = await json(res);
  assert.deepEqual([body.outcome, body.classification, body.matched], ["recorded", "external_refund", true]);

  const [c] = await cases();
  assert.deepEqual([c.kind, c.classification, c.status, c.paymentId, c.orderId, c.holdsPayment, c.providerStatus, c.amountCents, c.currency, c.providerIntentId, c.providerChargeId], ["refund", "external_refund", "open", payment.id, order.id, true, "succeeded", 12_500, "EUR", PI, "ch_1"]);
  assert.deepEqual([c.detail as Record<string, unknown>].map((d) => [d.paymentAmountCents, d.ledgerSucceededCents, d.ledgerRefunds]), [[12_500, 0, 0]], "the operator is shown what the ledger holds");
  const ex = await caseExceptions();
  assert.equal(ex.length, 1);
  assert.deepEqual([ex[0].type, ex[0].severity, ex[0].status, ex[0].orderId, ex[0].paymentId], ["provider_refund_external", "critical", "open", order.id, payment.id]);
  assert.match(ex[0].summary, /NOT in Tresbizz's refund ledger/);
  assert.match(ex[0].summary, /HOLD/);
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "provider_case.open", entityId: c.id } }), 1);
  assert.equal(await snapshot(), before, "no licence, order, payment or refund-ledger change, and no customer email");
  // the customer-facing order data carries no dispute or refund claim either
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: order.id } })).status, "fulfilled");
});

test("duplicate and concurrent deliveries of one event, and of two events for one object, give one case, one exception, one audit record", async () => {
  await paidOrder();
  setRefund("re_ext_1");
  const evt = refundEvt("re_ext_1");
  const same = await Promise.all(Array.from({ length: 6 }, () => deliver(evt, { env: OPS_ENV })));
  assert.deepEqual(same.map((r) => r.status), [200, 200, 200, 200, 200, 200]);
  const other = await Promise.all([deliver(refundEvt("re_ext_1", "refund.updated"), { env: OPS_ENV }), deliver(refundEvt("re_ext_1", "refund.created"), { env: OPS_ENV })]);
  assert.deepEqual(other.map((r) => r.status), [200, 200]);
  assert.equal(await t.db.providerCase.count(), 1);
  assert.equal((await caseExceptions()).length, 1);
  assert.equal(await t.db.adminAuditLog.count({ where: { action: { startsWith: "provider_case." } } }), 1);
  assert.equal(await t.db.emailOutbox.count({ where: { template: "provider_case_alert" } }), 2, "one message per configured recipient, once");
});

test("two cases for UNMATCHED payments racing to create the same case also end as one (unique key, retried)", async () => {
  const { payment } = await paidOrder();
  setRefund("re_amb_1", { amount: 100 });
  await t.sql(`UPDATE "Payment" SET "amountCents" = 999 WHERE id = $1`, [payment.id]); // no payment lock can serialise these: the match is unresolved
  const out = await Promise.all(Array.from({ length: 6 }, () => deliver(refundEvt("re_amb_1"))));
  assert.deepEqual(out.map((r) => r.status), Array(6).fill(200));
  assert.equal(await t.db.providerCase.count(), 1);
  assert.equal((await caseExceptions()).length, 1);
});

// ---------- known versus external refunds ----------

test("a refund Tresbizz made is NOT an alert: by provider id, by its own id in the metadata, and when the event beats the saved provider id", async () => {
  const { payment } = await paidOrder();
  const made = await refundAs(payment.id, 5_000);
  assert.equal(made.status, 201, JSON.stringify(await json(made)));
  const row = await t.db.refund.findFirstOrThrow({ where: { paymentId: payment.id } });
  assert.deepEqual([row.status, row.providerRefundId?.startsWith("re_lh_")], ["processing", true]);
  const before = await snapshot();

  // 1. the event carries no Tresbizz metadata (e.g. stripped), but the ledger holds that provider id
  setRefund(row.providerRefundId!, { amount: 5_000 });
  assert.deepEqual([(await json(await deliver(refundEvt(row.providerRefundId!, "refund.created", { amount: 5_000 }), { env: OPS_ENV }))).outcome, (await json(await deliver(refundEvt(row.providerRefundId!, "refund.updated"), { env: OPS_ENV }))).reason], ["ignored", "known_refund"]);

  // 2. the provider id was never saved (the event raced ahead), but Stripe's refund carries the ledger row's own id with the same amount
  await t.sql(`UPDATE "Refund" SET "providerRefundId" = NULL WHERE id = $1`, [row.id]);
  setRefund("re_lh_unsaved", { amount: 5_000, metadata: { licensehub_refund_id: row.id, checkout_session: payment.providerPaymentId } });
  const raced = await deliver(refundEvt("re_lh_unsaved", "refund.created", { amount: 5_000 }), { env: OPS_ENV });
  assert.equal((await json(raced)).reason, "known_refund");

  assert.equal(await t.db.providerCase.count(), 0);
  assert.equal((await caseExceptions()).length, 0);
  assert.equal(await t.db.emailOutbox.count({ where: { template: "provider_case_alert" } }), 0, "no alert for normal Tresbizz refunds, even with recipients configured");
  assert.equal(await snapshot(), before);
});

test("the same marker with a DIFFERENT amount is not recognised as ours: metadata alone proves nothing", async () => {
  const { payment } = await paidOrder();
  assert.equal((await refundAs(payment.id, 5_000)).status, 201);
  const row = await t.db.refund.findFirstOrThrow({ where: { paymentId: payment.id } });
  setRefund("re_copycat", { amount: 7_000, metadata: { licensehub_refund_id: row.id } });
  const res = await deliver(refundEvt("re_copycat"));
  assert.equal((await json(res)).outcome, "recorded");
  assert.equal((await cases())[0].providerObjectId, "re_copycat");
});

test("an external PARTIAL refund that is still pending, then succeeds, then is re-announced out of order: one case, converging to what Stripe says now", async () => {
  const { payment } = await paidOrder();
  setRefund("re_ext_p", { amount: 3_000, status: "pending" });
  assert.equal((await deliver(refundEvt("re_ext_p", "refund.created", { amount: 1, status: "pending" }))).status, 200);
  let [c] = await cases();
  assert.deepEqual([c.providerStatus, c.amountCents, c.holdsPayment], ["pending", 3_000, true], "the amount is the REFUND's, read back, not the body's");
  assert.equal((await caseExceptions()).length, 1);

  setRefund("re_ext_p", { amount: 3_000, status: "succeeded" });
  const upd = await deliver(refundEvt("re_ext_p", "refund.updated"));
  assert.equal(upd.status, 200);
  [c] = await cases();
  assert.equal(c.providerStatus, "succeeded");
  assert.equal((await caseExceptions()).length, 2, "one exception per provider status");

  // the OLD "created" event (it said pending) arrives again after the update: nothing regresses and nothing new is raised
  const stale = await deliver(refundEvt("re_ext_p", "refund.created", { status: "pending" }));
  assert.equal(stale.status, 200);
  [c] = await cases();
  assert.equal(c.providerStatus, "succeeded");
  assert.equal((await caseExceptions()).length, 2);
  assert.equal(await t.db.providerCase.count(), 1);
  assert.equal((await t.db.refund.count({ where: { paymentId: payment.id } })), 0, "no ledger row was invented for the cumulative or partial amount");
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: payment.id } })).status, "paid");
});

test("an external refund that FAILED or was cancelled before anyone saw it moved no money: not recorded; if a case exists its status is updated, never closed", async () => {
  await paidOrder();
  setRefund("re_ext_f", { status: "failed" });
  assert.equal((await json(await deliver(refundEvt("re_ext_f", "refund.failed")))).reason, "no_money_moved");
  assert.equal(await t.db.providerCase.count(), 0);
  setRefund("re_ext_g", { status: "succeeded" });
  await deliver(refundEvt("re_ext_g"));
  setRefund("re_ext_g", { status: "failed", failure_reason: "expired_or_canceled_card" });
  assert.equal((await deliver(refundEvt("re_ext_g", "refund.failed"))).status, 200);
  const [c] = await cases();
  assert.deepEqual([c.providerStatus, c.status, c.holdsPayment], ["failed", "open", true], "a later event never closes or releases a case");
});

test("an external refund while a Tresbizz refund is in flight without a provider id cannot be told apart: recorded as UNRESOLVED, not claimed as external", async () => {
  const { payment } = await paidOrder();
  world.refundMode = "timeout";
  assert.equal((await refundAs(payment.id, 4_000)).status, 201);
  const inflight = await t.db.refund.findFirstOrThrow({ where: { paymentId: payment.id } });
  assert.deepEqual([inflight.status, inflight.providerStatus, inflight.providerRefundId], ["failed", "unknown", null]);
  setRefund("re_who", { amount: 4_000 });
  const res = await deliver(refundEvt("re_who"));
  assert.equal((await json(res)).classification, "unresolved_refund");
  const [c] = await cases();
  assert.equal(c.holdsPayment, true);
  assert.equal((c.detail as Record<string, unknown>).localRefundInFlightWithoutProviderId, true);
  assert.match((await caseExceptions())[0].summary, /cannot classify/);
  assert.equal((await t.db.refund.findUniqueOrThrow({ where: { id: inflight.id } })).providerRefundId, null, "the in-flight ledger row was not given the provider's id by guesswork");
});

// ---------- the hold ----------

test("while held: no new refund, no first send, no retry (and nothing reaches Stripe); an existing processing refund still completes; release is explicit and audited", async () => {
  const { payment } = await paidOrder();
  // (a) a refund that failed (rejected) and could be retried, (b) one requested but never sent, (c) one already accepted by Stripe
  world.refundMode = "rejected";
  assert.equal((await refundAs(payment.id, 2_000)).status, 201);
  const failed = await t.db.refund.findFirstOrThrow({ where: { paymentId: payment.id, status: "failed" } });
  world.refundMode = "pending";
  assert.equal((await refundAs(payment.id, 1_000)).status, 201);
  const accepted = await t.db.refund.findFirstOrThrow({ where: { paymentId: payment.id, status: "processing" } });
  const requested = await requestRefund(t.db, { paymentId: payment.id, amountCents: 500, reason: "x", orderItemId: null, clientKey: "never-sent-1", actor, revealedPolicy: "deny", revealedAcknowledged: false, now: NOW });
  assert.ok(requested.ok && requested.refund.status === "requested");

  setRefund("re_ext_h", { amount: 12_500 });
  assert.equal((await deliver(refundEvt("re_ext_h"))).status, 200);
  const [c] = await cases();
  const posts = world.refundPosts;
  const before = await snapshot();

  // new request, same key repeated, retry, first send: every path is refused and none reaches the provider
  const fresh = await refundAs(payment.id, 100);
  assert.deepEqual([fresh.status, (await json(fresh)).error.code], [409, "payment_on_hold"]);
  assert.match((await json(fresh)).error.message, /on hold/);
  const retry = await admin().refundRetryPost(req("POST", `/api/admin/refunds/${failed.id}/retry`, { body: { confirm: true, reason: "retry it" } }), ctx({ id: failed.id }));
  assert.equal(retry.status, 409);
  assert.match((await json(retry)).error.message, /on hold/);
  assert.deepEqual(await executeRefund(t.db, requested.ok ? requested.refund.id : "", stripeProvider(), actor, NOW), { ok: false, code: "payment_on_hold" });
  assert.deepEqual(await requestRefund(t.db, { paymentId: payment.id, amountCents: 100, reason: "x", orderItemId: null, clientKey: "fresh-2", actor, revealedPolicy: "deny", revealedAcknowledged: false, now: NOW }), { ok: false, code: "payment_on_hold" });
  assert.equal(world.refundPosts, posts);
  assert.equal(await snapshot(), before);

  // an already-accepted refund is untouched by the hold and still completes when Stripe confirms it (the hold never rewrites the ledger)
  const done = await deliver({ id: "evt_ok_1", type: "refund.updated", livemode: false, data: { object: { id: accepted.providerRefundId, amount: 1_000, currency: "eur", status: "succeeded", metadata: { checkout_session: payment.providerPaymentId } } } });
  assert.equal((await json(done)).outcome, "applied");
  assert.equal((await t.db.payment.findUniqueOrThrow({ where: { id: payment.id } })).status, "partially_refunded");
  assert.equal((await t.db.providerCase.findUniqueOrThrow({ where: { id: c.id } })).status, "open", "completing a refund did not release anything");

  // release: explicit, audited, closes the case's exceptions, changes nothing else
  const afterEvents = await snapshot();
  const rel = await release(c.id, "Compared Stripe with the ledger: the external refund is the whole payment");
  assert.equal(rel.status, 200, JSON.stringify(await json(rel)));
  assert.deepEqual([(await json(rel)).data.already, (await json(rel)).data.holdReleased], [false, true]);
  const closed = await t.db.providerCase.findUniqueOrThrow({ where: { id: c.id } });
  assert.deepEqual([closed.status, closed.resolvedBy, closed.resolvedProviderStatus], ["resolved", "admin:test-admin", "succeeded"]);
  assert.deepEqual((await caseExceptions()).map((e) => e.status), ["resolved"]);
  const audit = await t.db.adminAuditLog.findFirstOrThrow({ where: { action: "provider_case.release" } });
  assert.deepEqual([audit.adminId, audit.entityId, (audit.metadata as Record<string, unknown>).note], ["test-admin", c.id, "Compared Stripe with the ledger: the external refund is the whole payment"]);
  assert.equal(await snapshot(), afterEvents);
  assert.equal((await json(await release(c.id))).data.already, true, "a repeat is harmless");
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "provider_case.release" } }), 1);

  // refunds work again, through the normal rules
  const again = await refundAs(payment.id, 100);
  assert.equal(again.status, 201, JSON.stringify(await json(again)));
});

test("the hold does not bypass the unknown-outcome and idempotency rules: after release the unknown outcome still blocks a NEW refund, and the same key is the same refund", async () => {
  const { payment } = await paidOrder();
  world.refundMode = "timeout";
  const first = await refundAs(payment.id, 3_000, "same-key-0001");
  assert.equal(first.status, 201);
  const unknown = await t.db.refund.findFirstOrThrow({ where: { paymentId: payment.id } });
  assert.deepEqual([unknown.status, unknown.providerStatus], ["failed", "unknown"]);

  setRefund("re_ext_u", { amount: 500 });
  await deliver(refundEvt("re_ext_u"));
  const [c] = await cases();
  assert.equal(((await json(await refundAs(payment.id, 100))).error.code), "payment_on_hold");
  assert.equal((await release(c.id)).status, 200);
  assert.equal(((await json(await refundAs(payment.id, 100))).error.code), "refund_outcome_unknown", "the older protection still applies");
  world.refundMode = "pending";
  const same = await refundAs(payment.id, 3_000, "same-key-0001");
  assert.equal(same.status, 200, "the same Idempotency-Key is the same refund, not a second one");
  assert.equal(await t.db.refund.count({ where: { paymentId: payment.id } }), 1);
});

test("a hold and concurrent local refund requests cannot interleave badly: every outcome is a clean grant or a clean refusal, and the next request is refused", async () => {
  const { payment } = await paidOrder();
  setRefund("re_ext_r", { amount: 2_000 });
  const keys = ["race-a-0001", "race-b-0001", "race-c-0001"];
  const out = await Promise.all([deliver(refundEvt("re_ext_r")), ...keys.map((k) => refundAs(payment.id, 1_000, k))]);
  assert.equal(out[0].status, 200);
  for (const r of out.slice(1)) {
    const body = await json(r);
    assert.ok(r.status === 201 || (r.status === 409 && body.error.code === "payment_on_hold"), `${r.status} ${JSON.stringify(body)}`);
  }
  // A request that won the order lock BEFORE the hold is recorded as "requested"; if the hold landed before its send it is refused (409) and
  // stays "requested". Either way nothing reaches Stripe that the ledger does not account for.
  const rows = await t.db.refund.findMany({ where: { paymentId: payment.id } });
  const sentToStripe = rows.filter((r) => r.providerRefundId !== null).length;
  assert.equal(world.refundPosts, sentToStripe, "every refund Stripe received is in the ledger with its provider id");
  assert.ok(rows.every((r) => r.providerRefundId !== null || r.status === "requested"), "an unsent refund is only ever 'requested'");
  assert.ok(sentToStripe <= out.slice(1).filter((r) => r.status === 201).length);
  assert.equal(await t.db.providerCase.count(), 1);
  // granted before the hold: the case is "unresolved" (a refund of ours was in flight without a provider id); refused: plainly external
  assert.ok(["external_refund", "unresolved_refund"].includes((await t.db.providerCase.findFirstOrThrow()).classification));
  assert.equal(((await json(await refundAs(payment.id, 100))).error.code), "payment_on_hold");
});

// ---------- disputes ----------

test("a dispute's life: created, updated, lost, then a LATE WIN, then a late loss again: updates never close it, an operator does, and a later change reopens it", async () => {
  const { order, payment } = await paidOrder();
  const before = await snapshot();
  setDispute("du_1", { status: "needs_response" });
  const created = await deliver(disputeEvt("du_1"), { env: OPS_ENV });
  assert.equal((await json(created)).classification, "dispute");
  let [c] = await cases();
  assert.deepEqual([c.kind, c.paymentId, c.holdsPayment, c.providerStatus, c.dueBy?.toISOString()], ["dispute", payment.id, true, "needs_response", "2030-01-01T00:00:00.000Z"]);
  assert.match((await caseExceptions())[0].summary, /evidence is due 2030-01-01/);
  assert.equal(((await json(await refundAs(payment.id, 100))).error.code), "payment_on_hold");

  setDispute("du_1", { status: "under_review" });
  await deliver(disputeEvt("du_1", "charge.dispute.updated"), { env: OPS_ENV });
  setDispute("du_1", { status: "lost" });
  await deliver(disputeEvt("du_1", "charge.dispute.closed"), { env: OPS_ENV });
  // out of order: the first event is delivered again after the closure; the read-back says "lost", so nothing regresses
  await deliver(disputeEvt("du_1", "charge.dispute.created"), { env: OPS_ENV });
  [c] = await cases();
  assert.deepEqual([c.providerStatus, c.status, c.holdsPayment], ["lost", "open", true]);
  assert.deepEqual((await caseExceptions()).map((e) => e.status), ["open", "open", "open"], "one exception per provider status, none auto-closed");

  setDispute("du_1", { status: "won" });
  await deliver(disputeEvt("du_1", "charge.dispute.funds_reinstated"), { env: OPS_ENV });
  [c] = await cases();
  assert.deepEqual([c.providerStatus, c.status], ["won", "open"], "even a win does not release the hold by itself");
  assert.equal(((await json(await refundAs(payment.id, 100))).error.code), "payment_on_hold");

  assert.equal((await release(c.id, "Won; ledger agrees")).status, 200);
  assert.equal((await refundAs(payment.id, 100)).status, 201);
  // the provider's status changes AGAIN after the operator resolved it (a late loss): the case reopens and the hold returns
  setDispute("du_1", { status: "lost" });
  const late = await deliver(disputeEvt("du_1", "charge.dispute.updated"), { env: OPS_ENV });
  assert.equal((await json(late)).outcome, "recorded");
  [c] = await cases();
  assert.deepEqual([c.status, c.providerStatus, c.holdsPayment, c.resolvedAt, c.resolvedBy], ["open", "lost", true, null, null]);
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "provider_case.reopen" } }), 1);
  assert.deepEqual((await caseExceptions()).filter((e) => e.status === "open").length, 1, "the reopened case is raised again, although 'lost' was announced before");
  assert.equal(await t.db.emailOutbox.count({ where: { template: "provider_case_alert", dedupeKey: { contains: ":lost:1:" } } }), 2, "and emailed again, once per recipient");
  assert.equal(((await json(await refundAs(payment.id, 100))).error.code), "payment_on_hold");
  // the same status announced again after a resolve does NOT reopen it
  assert.equal((await release(c.id, "Lost for good, handled")).status, 200);
  await deliver(disputeEvt("du_1", "charge.dispute.updated"), { env: OPS_ENV });
  assert.equal((await t.db.providerCase.findFirstOrThrow()).status, "resolved");

  const after = JSON.parse(await snapshot());
  assert.equal(after.orders[0].status, "fulfilled", `order ${order.id} untouched by dispute events`);
  assert.deepEqual(after.keys, JSON.parse(before).keys);
  assert.deepEqual(after.assignments, JSON.parse(before).assignments, "no licence was revoked by any dispute outcome");
  assert.equal(after.payments[0].status, "paid", "no dispute outcome moved the payment (the operator's own pending refund has not completed)");
});

test("an older read never overwrites a newer one (two readers racing for the same dispute)", async () => {
  await paidOrder();
  setDispute("du_s", { status: "lost" });
  await deliver(disputeEvt("du_s"), { now: new Date("2030-01-15T12:00:00Z") });
  setDispute("du_s", { status: "under_review" }); // a read taken EARLIER than the one stored, finishing last
  const res = await deliver(disputeEvt("du_s", "charge.dispute.updated"), { now: new Date("2030-01-15T11:00:00Z") });
  assert.equal((await json(res)).outcome, "stale");
  assert.equal((await t.db.providerCase.findFirstOrThrow()).providerStatus, "lost");
});

// ---------- unknown, shared-account, inconsistent ----------

test("unknown objects: not at Stripe for this account, no checkout of ours, a checkout we never stored, no identifiers: all acknowledged, nothing recorded, nothing guessed", async () => {
  await paidOrder();
  const before = await snapshot();
  const quiet = async (evt: unknown, reason: string) => {
    const res = await deliver(evt, { env: OPS_ENV });
    assert.equal(res.status, 200, reason);
    assert.deepEqual([(await json(res)).outcome, (await json(res)).reason], ["ignored", reason]);
  };
  await quiet(refundEvt("re_missing"), "not_found_at_provider"); // another account's refund: Stripe answers 404 for ours
  setRefund("re_other_pi", { payment_intent: "pi_OTHER_APP" });
  await quiet(refundEvt("re_other_pi"), "not_ours"); // a payment intent with no checkout
  world.sessionsByIntent.pi_SHARED = [{ id: "cs_live_not_stored", payment_intent: "pi_SHARED", amount_total: 12_500, currency: "eur" }];
  setRefund("re_shared", { payment_intent: "pi_SHARED" });
  await quiet(refundEvt("re_shared"), "not_ours"); // a checkout Tresbizz never stored (another application on the account)
  setRefund("re_no_ids", { payment_intent: null, charge: null });
  await quiet(refundEvt("re_no_ids"), "not_ours");
  world.charges.ch_nopi = { id: "ch_nopi", payment_intent: null };
  setDispute("du_nopi", { payment_intent: null, charge: "ch_nopi" });
  await quiet(disputeEvt("du_nopi"), "not_ours");
  assert.equal((await deliver({ id: "evt_noid", type: "charge.dispute.created", livemode: false, data: { object: {} } })).status, 200, "an event without an object id is acknowledged and ignored");
  assert.equal((await deliver({ id: "evt_conn", account: "acct_connected", type: "charge.dispute.created", livemode: false, data: { object: { id: "du_1" } } })).status, 200);
  assert.equal(await t.db.providerCase.count(), 0);
  assert.equal((await caseExceptions()).length, 0);
  assert.equal(await t.db.emailOutbox.count({ where: { template: "provider_case_alert" } }), 0);
  assert.equal(await snapshot(), before);
});

test("inconsistent objects are UNRESOLVED, never matched by guess: wrong amount, wrong currency, refund larger than the payment, two payments for one intent", async () => {
  const a = await paidOrder("K1");
  // wrong checkout amount at Stripe vs the local payment
  world.sessionsByIntent[PI][0] = { ...world.sessionsByIntent[PI][0], amount_total: 9_999 };
  setRefund("re_amt", { amount: 100 });
  assert.equal((await json(await deliver(refundEvt("re_amt")))).matched, false);
  world.sessionsByIntent[PI][0] = { ...world.sessionsByIntent[PI][0], amount_total: 12_500 };
  // wrong currency on the refund, and a refund larger than the payment
  setRefund("re_cur", { amount: 100, currency: "usd" });
  setRefund("re_big", { amount: 99_999 });
  setDispute("du_cur", { currency: "usd" });
  for (const evt of [refundEvt("re_cur"), refundEvt("re_big"), disputeEvt("du_cur")]) assert.equal((await json(await deliver(evt))).matched, false);
  // two Tresbizz payments linked to one provider payment intent
  const b = await paidOrder("K2");
  world.sessionsByIntent[PI] = [world.sessionsByIntent[PI][0], { id: b.cs, object: "checkout.session", payment_intent: PI, amount_total: b.payment.amountCents, currency: "eur" }];
  setRefund("re_two", { amount: 100 });
  assert.equal((await json(await deliver(refundEvt("re_two")))).matched, false);

  const all = await cases();
  assert.equal(all.length, 5);
  for (const c of all) assert.deepEqual([c.paymentId, c.orderId, c.holdsPayment, c.status, c.classification.startsWith("unresolved")], [null, null, false, "open", true], c.providerObjectId);
  assert.ok(all.every((c) => typeof (c.detail as Record<string, unknown>).unresolvedReason === "string"));
  assert.deepEqual((await caseExceptions()).map((e) => [e.type, e.severity, e.paymentId]).every(([, s, p]) => s === "critical" && p === null), true);
  // nothing was held, because nothing was proven
  assert.equal((await refundAs(a.payment.id, 100)).status, 201);
});

test("mode mismatch (a live event to a test key): acknowledged without recording, and a warning exception says the configuration is wrong", async () => {
  await paidOrder();
  setRefund("re_live");
  const res = await deliver({ ...refundEvt("re_live"), livemode: true });
  assert.deepEqual([res.status, (await json(res)).reason], [200, "mode_mismatch"]);
  assert.equal(await t.db.providerCase.count(), 0);
  assert.equal((await t.db.opsException.findMany({ where: { type: "provider_mode_mismatch" } })).length, 1);
  assert.deepEqual(world.lookups, [], "no provider call was made with the wrong mode's credentials");
});

// ---------- provider and database failures ----------

test("provider lookup timeout / 5xx / permission error: NOT acknowledged (503), nothing recorded, an exception says so once per event; redelivery succeeds", async () => {
  await paidOrder();
  setRefund("re_ext_t");
  const evt = refundEvt("re_ext_t");
  for (const fail of ["timeout", "http500", "forbidden"] as const) {
    world.fail = fail;
    const res = await deliver(evt);
    assert.deepEqual([res.status, (await json(res)).error.code], [503, "provider_lookup_failed"], fail);
  }
  assert.equal(await t.db.providerCase.count(), 0);
  const lookup = await t.db.opsException.findMany({ where: { type: "provider_activity_lookup_failed" } });
  assert.equal(lookup.length, 1, "the same event raised it once");
  assert.equal(lookup[0].severity, "warning");

  world.fail = null;
  const ok = await deliver(evt);
  assert.equal(ok.status, 200);
  assert.equal(await t.db.providerCase.count(), 1);
});

test("pagination: every page of checkouts is read (a match on the LAST page is found); an unbounded listing is refused, not guessed", async () => {
  const a = await paidOrder("K1");
  const b = await paidOrder("K2", "pi_pages");
  // payment B's checkout is the 3rd of 3 checkouts linked to its intent, listed one per page
  world.sessionsByIntent.pi_pages = [{ id: "cs_filler_1", payment_intent: "pi_pages", amount_total: 1, currency: "eur" }, { id: "cs_filler_2", payment_intent: "pi_pages", amount_total: 1, currency: "eur" }, ...world.sessionsByIntent.pi_pages];
  world.pageSize = 1;
  setRefund("re_paged", { payment_intent: "pi_pages", amount: 100 });
  const res = await deliver(refundEvt("re_paged"));
  assert.equal((await json(res)).matched, true);
  assert.equal((await cases())[0].paymentId, b.payment.id);
  assert.notEqual(b.payment.id, a.payment.id);
  assert.equal(world.lookups.filter((l) => l.startsWith("/checkout/sessions")).length, 3);

  world.fail = "endless";
  setRefund("re_endless", { payment_intent: "pi_endless" });
  const bad = await deliver(refundEvt("re_endless"));
  assert.deepEqual([bad.status, (await json(bad)).error.code], [503, "provider_lookup_failed"]);
  assert.equal(await t.db.providerCase.count(), 1);
});

test("a failed durable write: NOT acknowledged (503), the transaction leaves no half-written case, exception or email, and the redelivery records it", async () => {
  await paidOrder();
  setRefund("re_ext_w");
  await t.sql(`CREATE FUNCTION fail_case_write() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'simulated write failure'; END $$ LANGUAGE plpgsql; CREATE TRIGGER fail_case_write BEFORE INSERT ON "ProviderCase" FOR EACH ROW EXECUTE FUNCTION fail_case_write()`);
  const evt = refundEvt("re_ext_w");
  const res = await deliver(evt, { env: OPS_ENV });
  assert.deepEqual([res.status, (await json(res)).error.code], [503, "activity_not_recorded"]);
  assert.equal(await t.db.providerCase.count(), 0);
  assert.deepEqual([(await caseExceptions()).length, await t.db.emailOutbox.count({ where: { template: "provider_case_alert" } }), await t.db.adminAuditLog.count({ where: { action: { startsWith: "provider_case." } } })], [0, 0, 0]);
  await t.sql(`DROP TRIGGER fail_case_write ON "ProviderCase"; DROP FUNCTION fail_case_write()`);
  assert.equal((await deliver(evt, { env: OPS_ENV })).status, 200);
  assert.equal(await t.db.providerCase.count(), 1);
});

// ---------- notifications ----------

test("no recipient configured: the case, hold and exception still exist; nothing is queued; the case and the configuration say so", async () => {
  await paidOrder();
  setRefund("re_ext_n");
  await deliver(refundEvt("re_ext_n"));
  const [c] = await cases();
  assert.deepEqual([c.notification, await t.db.emailOutbox.count({ where: { template: "provider_case_alert" } })], ["not_configured", 0]);
  const list = await json(await admin().providerCases(req("GET", "/api/admin/provider-cases")));
  assert.deepEqual([list.data[0].delivery, list.data[0].holdActive], ["not_configured", true]);
  assert.equal(describeConfig(ENV, true).operatorAlerts.recipients, "not_configured");
  assert.deepEqual(describeConfig(OPS_ENV, true).operatorAlerts, { recipients: "configured", count: 2 });
  assert.equal(describeConfig({ ...ENV, OPS_ALERT_EMAIL: "nope, ok@example.test" }, true).operatorAlerts.recipients, "invalid");
});

test("queued, sent and failed are told apart; the message names no customer and never claims anyone acted; a duplicate or an unchanged status adds none; a changed status adds one per recipient", async () => {
  const { customerEmail } = await paidOrder();
  setDispute("du_m", { status: "needs_response" });
  const evt = disputeEvt("du_m");
  await deliver(evt, { env: { ...OPS_ENV, OPS_ALERT_EMAIL: "ops@example.test, not-an-address, Ops2@example.test" } });
  const mails = () => t.db.emailOutbox.findMany({ where: { template: "provider_case_alert" }, orderBy: { toEmail: "asc" } });
  let m = await mails();
  assert.deepEqual(m.map((x) => [x.toEmail, x.status]), [["ops2@example.test", "pending"], ["ops@example.test", "pending"]], "the invalid entry is ignored, the rest are used");
  assert.equal((await cases())[0].notification, "queued");
  const view = async () => (await json(await admin().providerCases(req("GET", "/api/admin/provider-cases")))).data[0].delivery;
  assert.equal(await view(), "queued", "queued is not delivered");
  for (const x of m) {
    assert.doesNotMatch(x.textBody, new RegExp(customerEmail.replace(".", "\\.")), "no customer detail");
    assert.match(x.textBody, /du_m/);
    assert.match(x.textBody, /not a sign that anyone has acted/);
    assert.doesNotMatch(x.textBody, /\b(has been|was) (refunded|resolved|fixed)\b/i);
  }
  // duplicate event and an update that changes nothing add no message
  await deliver(evt, { env: OPS_ENV });
  await deliver(disputeEvt("du_m", "charge.dispute.updated"), { env: OPS_ENV });
  assert.equal((await mails()).length, 2);

  // the outbox is the evidence: one recipient sent, one dead (customer mail from the order is set aside so only the alerts are claimed)
  await t.sql(`UPDATE "EmailOutbox" SET status = 'sent', "sentAt" = now() WHERE template <> 'provider_case_alert'`);
  const claimed = await claimDue(t.db, NOW, 10);
  assert.equal(claimed.length, 2);
  await markSent(t.db, claimed[0].id, "smtp-1", NOW);
  assert.equal(await view(), "queued", "one sent, one still sending: not yet 'sent'");
  let attempts = claimed[1].attempts;
  for (;;) {
    if ((await markFailed(t.db, claimed[1].id, attempts, "smtp refused", NOW)) === "dead") break;
    const again = await claimDue(t.db, new Date(NOW.getTime() + 48 * 3_600_000 * attempts), 10);
    attempts = again[0].attempts;
    assert.ok(attempts <= MAX_ATTEMPTS);
  }
  assert.equal(await view(), "failed");
  await t.sql(`UPDATE "EmailOutbox" SET status = 'sent', "sentAt" = now(), "lockedUntil" = NULL, "lastError" = NULL WHERE template = 'provider_case_alert'`);
  assert.equal(await view(), "sent");

  // a CHANGED provider status is a new alert per recipient
  setDispute("du_m", { status: "lost" });
  await deliver(disputeEvt("du_m", "charge.dispute.closed"), { env: { ...OPS_ENV, OPS_ALERT_EMAIL: "ops@example.test, Ops2@example.test" } });
  m = await mails();
  assert.equal(m.length, 4);
  assert.match(m.find((x) => x.subject.startsWith("Update:"))?.subject ?? "", /Update: Payment provider dispute needs review/);
  assert.equal(await view(), "queued", "the delivery shown is for the CURRENT status");
});

// ---------- authorization and no unintended change ----------

test("authorization: only refunds:process releases; a plain administrator may list but not release; anonymous and customers get nothing; a bad body or id changes nothing", async () => {
  await paidOrder();
  setDispute("du_a");
  await deliver(disputeEvt("du_a"));
  const [c] = await cases();
  const plain = admin({ id: "plain-admin", role: "admin" });

  const denied = await release(c.id, "I would like to", plain);
  assert.deepEqual([denied.status, (await json(denied)).error.code], [403, "forbidden"]);
  assert.equal((await plain.providerCases(req("GET", "/api/admin/provider-cases"))).status, 200, "payments:read lets an administrator SEE the case");
  const anon = buildAdminApi(testDeps(t.db, { env: ENV, session: null }) as never);
  assert.equal((await anon.providerCaseReleasePost(req("POST", `/api/admin/provider-cases/${c.id}/release`, { body: { confirm: true, reason: "no" } }), ctx({ id: c.id }))).status, 401);
  assert.equal((await anon.providerCases(req("GET", "/api/admin/provider-cases"))).status, 401);
  const shopper = await createCustomer(t.db, "shopper@example.test");
  const asCustomer = admin({ env: ENV });
  const viaCustomer = await asCustomer.providerCaseReleasePost(req("POST", `/api/admin/provider-cases/${c.id}/release`, { body: { confirm: true, reason: "no" }, as: `customer:${shopper}` }), ctx({ id: c.id }));
  assert.equal(viaCustomer.status, 403);
  const bad = async (body: unknown) => (await admin().providerCaseReleasePost(req("POST", `/api/admin/provider-cases/${c.id}/release`, { body }), ctx({ id: c.id }))).status;
  assert.deepEqual([await bad({ confirm: true }), await bad({ reason: "no confirm" }), await bad({ confirm: false, reason: "no" }), await bad({ confirm: true, reason: "ok ok", extra: 1 })].every((s) => s === 422 || s === 400), true);
  assert.equal((await t.db.providerCase.findUniqueOrThrow({ where: { id: c.id } })).status, "open", "none of those released it");
  assert.equal((await admin().providerCaseReleasePost(req("POST", "/api/admin/provider-cases/nope/release", { body: { confirm: true, reason: "x y z" } }), ctx({ id: "nope" }))).status, 404);
  assert.equal((await admin().providerCaseReleasePost(req("POST", "/api/admin/provider-cases/ckabcdefghijklmnopqrstuvw/release", { body: { confirm: true, reason: "x y z" } }), ctx({ id: "ckabcdefghijklmnopqrstuvw" }))).status, 404);
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "provider_case.release" } }), 0, "nothing was released, so nothing was audited as released");
});

test("detection and the hold touch no licence, key, order, payment or ledger row across a mixed run of refunds and disputes, and send no customer email", async () => {
  await paidOrder("K1");
  await paidOrder("K2", "pi_two");
  const before = await snapshot();
  setRefund("re_a", { amount: 1_000 });
  setRefund("re_b", { payment_intent: "pi_two", amount: 12_500 });
  setDispute("du_a", { payment_intent: "pi_two", status: "lost" });
  for (const e of [refundEvt("re_a"), refundEvt("re_b"), disputeEvt("du_a"), disputeEvt("du_a", "charge.dispute.closed")]) assert.equal((await deliver(e, { env: OPS_ENV })).status, 200);
  assert.equal(await t.db.providerCase.count(), 3);
  assert.equal(await snapshot(), before);
  const keys = await t.db.licenceInventory.findMany({ select: { status: true } });
  assert.ok(keys.every((k) => k.status === "assigned" || k.status === "delivered"), "no key was revoked or released");
});

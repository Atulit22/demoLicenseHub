// The dashboard "Revenue" figure on real PostgreSQL (Phase A, task 2). It used to sum only orders whose paymentStatus was exactly "paid", so
// the moment an order was partly refunded its WHOLE total vanished from the first screen while the Sales report (gross, refunded, net) was
// right. These tests pin the dashboard to the report: paid orders count once, refunds come off only when the provider confirmed them, an
// order that never reached "paid" is never revenue, and a window includes its start and excludes its end. Synthetic data, fake provider.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { buildAdminApi } from "../admin/api";
import { createFakePaymentProvider } from "../commerce/providers/fake";
import { setLogSink } from "../logger";
import { paidRevenue } from "../repositories/adminCommerce";
import { salesReport } from "../repositories/reports";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, CONSENT, createCustomer, createVariant, ENABLED_ENV, SITE, testDeps } from "../testing/fixtures";
import { buildHandlers } from "./handlers";

const fake = createFakePaymentProvider({ webhookSecret: ENABLED_ENV.PAYMENT_WEBHOOK_SECRET });
let t: TestDatabase;
let evt = 0;
let k = 0;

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

const admin = () => buildAdminApi(testDeps(t.db, { session: { kind: "admin", id: "test-admin", role: "super_admin" } }) as never);
const shop = () => buildHandlers(testDeps(t.db));
const ctx = (params: Record<string, string>) => ({ params: Promise.resolve(params) });
const json = async (r: Response) => (await r.clone().json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function req(method: string, path: string, o: { body?: unknown; as?: string; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { origin: SITE, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.as ? { "x-test-session": o.as } : {}), ...o.headers };
  return new Request(`${SITE}${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
}
const webhook = (signed: { rawBody: string; headers: Record<string, string> }) => shop().webhook(new Request(`${SITE}/api/payments/webhook/fake`, { method: "POST", headers: signed.headers, body: signed.rawBody }), ctx({ provider: "fake" }));

/** Places an order for one synthetic key (price 100.00 default); optionally pays it. Every call uses its own product, customer and key. */
async function order(opts: { paid: boolean; priceCents?: number }) {
  const n = ++k;
  const sku = `REV${n}`;
  await createVariant(t.db, { key: sku.toLowerCase(), sku: `${sku}-SKU`, priceCents: opts.priceCents ?? 10_000 });
  const csv = ["product,license_key,region", `${sku}-SKU,${sku}-KEY-1,`].join("\n");
  assert.equal((await admin().licenceImport(req("POST", "/api/admin/licences/import", { body: { mode: "commit", format: "csv", content: csv } }))).status, 201);
  const id = await createCustomer(t.db, `rev${n}@example.test`);
  const as = `customer:${id}`;
  const h = shop();
  await h.cartCreate(req("POST", "/api/cart", { as, body: {} }));
  await h.cartItemsPost(req("POST", "/api/cart/items", { as, body: { variantId: `test-${sku.toLowerCase()}`, quantity: 1 } }));
  const res = await h.ordersPost(req("POST", "/api/orders", { as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: { "idempotency-key": `order-key-rev-${n}-0001` } }));
  assert.equal(res.status, 201, JSON.stringify(await json(res)));
  const orderId = (await json(res)).order.id as string;
  if (!opts.paid) return { orderId, as, payment: null };
  const pay = await h.paymentsPost(req("POST", "/api/payments", { as, body: { orderId }, headers: { "idempotency-key": `pay-key-rev-${n}-0001` } }));
  assert.equal(pay.status, 201, JSON.stringify(await json(pay)));
  const p = await t.db.payment.findFirstOrThrow({ where: { orderId } });
  assert.equal((await webhook(fake.signEvent({ id: `evt-paid-${p.id}`, type: "payment.paid", providerPaymentId: p.providerPaymentId!, amountCents: p.amountCents, currency: p.currency }))).status, 200);
  return { orderId, as, payment: await t.db.payment.findUniqueOrThrow({ where: { id: p.id } }) };
}

/** Requests a refund and, when `confirm`, has the provider confirm it (status succeeded). */
async function refund(payment: { id: string; providerPaymentId: string | null; currency: string }, amountCents: number, confirm = true) {
  const res = await admin().refundPost(req("POST", `/api/admin/payments/${payment.id}/refunds`, { body: { confirm: true, reason: "Customer request", amountCents }, headers: { "idempotency-key": `refund-key-rev-${++k}-xxxx` } }), ctx({ id: payment.id }));
  assert.equal(res.status, 201, JSON.stringify(await json(res)));
  const view = (await json(res)).data as { providerRefundId: string; amountCents: number };
  if (confirm) assert.equal((await webhook(fake.signEvent({ id: `evt-refund-${++evt}`, type: "refund.succeeded", providerPaymentId: payment.providerPaymentId!, providerRefundId: view.providerRefundId, amountCents: view.amountCents, currency: payment.currency } as never))).status, 200);
}

const revenue = async (range?: { from: Date; to: Date }) => paidRevenue(t.db, range);
const dashboardRevenue = async () => (await json(await admin().dashboard(req("GET", "/api/admin/dashboard")))).data.revenue as { currency: string; totalCents: number }[];
const everything = { from: new Date("2000-01-01T00:00:00Z"), to: new Date("2100-01-01T00:00:00Z") };

test("no orders: no revenue at all", async () => {
  assert.deepEqual(await revenue(), []);
  assert.deepEqual(await dashboardRevenue(), []);
});

test("a fully paid order counts its whole total", async () => {
  const { payment } = await order({ paid: true });
  const [row] = await revenue();
  assert.deepEqual([row.currency, row.totalCents, row.grossCents, row.refundedCents], [payment!.currency, payment!.amountCents, payment!.amountCents, 0]);
});

test("a PARTIALLY refunded order stays in revenue, less the confirmed refund (the old query dropped the whole order)", async () => {
  const { orderId, payment } = await order({ paid: true });
  await refund(payment!, 2_500);
  const o = await t.db.order.findUniqueOrThrow({ where: { id: orderId } });
  assert.equal(o.paymentStatus, "partially_refunded", "this is the state the old query ignored");
  const [row] = await revenue();
  assert.deepEqual([row.grossCents, row.refundedCents, row.totalCents], [payment!.amountCents, 2_500, payment!.amountCents - 2_500]);
  assert.deepEqual((await dashboardRevenue()).map((r) => r.totalCents), [payment!.amountCents - 2_500], "the dashboard tile shows the net figure");
});

test("a FULLY refunded order is a sale and a refund: gross stays, net is zero", async () => {
  const { payment } = await order({ paid: true });
  await refund(payment!, payment!.amountCents);
  const [row] = await revenue();
  assert.deepEqual([row.grossCents, row.refundedCents, row.totalCents], [payment!.amountCents, payment!.amountCents, 0]);
});

test("several refunds on one order add up; a refund the provider has not confirmed is not subtracted", async () => {
  const { payment } = await order({ paid: true });
  await refund(payment!, 1_000);
  await refund(payment!, 1_500);
  await refund(payment!, 700, false); // processing: requested at the provider, not confirmed
  const [row] = await revenue();
  assert.deepEqual([row.refundedCents, row.totalCents], [2_500, payment!.amountCents - 2_500]);
});

test("unpaid and cancelled orders are never revenue", async () => {
  const unpaid = await order({ paid: false });
  const toCancel = await order({ paid: false });
  const cancelled = await admin().orderCancelPost(req("POST", `/api/admin/orders/${toCancel.orderId}/cancel`, { body: { confirm: true, reason: "Customer asked by phone" } }), ctx({ id: toCancel.orderId }));
  assert.equal(cancelled.status, 200, JSON.stringify(await json(cancelled)));
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: toCancel.orderId } })).status, "cancelled");
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: unpaid.orderId } })).paymentStatus, "unpaid");
  assert.deepEqual(await revenue(), []);
  const paid = await order({ paid: true });
  assert.deepEqual((await revenue()).map((r) => r.totalCents), [paid.payment!.amountCents], "only the paid order counts, beside the unpaid and cancelled ones");
});

test("the dashboard and the Sales report agree, for the whole history and for a window that includes its start and excludes its end", async () => {
  const a = await order({ paid: true, priceCents: 10_000 });
  const b = await order({ paid: true, priceCents: 5_000 });
  await order({ paid: false });
  await refund(a.payment!, 3_000);
  await refund(b.payment!, b.payment!.amountCents);
  // fix the dates: a paid on 10 Jan 12:00, b paid on 20 Jan 00:00 exactly; a's refund 12 Jan, b's refund 25 Jan
  const paidAt = async (orderId: string, at: string) => t.sql(`UPDATE "OrderStatusEvent" SET "createdAt" = $1 WHERE "orderId" = $2 AND "toStatus" = 'paid'`, [at, orderId]);
  await paidAt(a.orderId, "2030-01-10T12:00:00Z");
  await paidAt(b.orderId, "2030-01-20T00:00:00Z");
  // a succeeded refund is immutable (Refund_guard), so the fixture dates are set with the guard off, in this throw-away database only
  await t.sql(`ALTER TABLE "Refund" DISABLE TRIGGER USER`);
  await t.sql(`UPDATE "Refund" SET "completedAt" = $1 WHERE "paymentId" = $2`, ["2030-01-12T00:00:00Z", a.payment!.id]);
  await t.sql(`UPDATE "Refund" SET "completedAt" = $1 WHERE "paymentId" = $2`, ["2030-01-25T00:00:00Z", b.payment!.id]);
  await t.sql(`ALTER TABLE "Refund" ENABLE TRIGGER USER`);

  const windows: Record<string, { from: Date; to: Date }> = {
    "all history": everything,
    "first sale only (b starts exactly at the exclusive end)": { from: new Date("2030-01-10T12:00:00Z"), to: new Date("2030-01-20T00:00:00Z") },
    "second sale only (b starts exactly at the inclusive start)": { from: new Date("2030-01-20T00:00:00Z"), to: new Date("2030-02-01T00:00:00Z") },
    "refund of the first sale only": { from: new Date("2030-01-11T00:00:00Z"), to: new Date("2030-01-13T00:00:00Z") },
    "before anything": { from: new Date("2029-01-01T00:00:00Z"), to: new Date("2029-02-01T00:00:00Z") },
  };
  for (const [name, range] of Object.entries(windows)) {
    const rep = (await salesReport(t.db, range)).summary;
    const dash = await revenue(range);
    assert.deepEqual(dash.map((r) => [r.currency, r.grossCents, r.refundedCents, r.totalCents]), rep.map((s) => [s.currency, s.grossCents, s.refundedCents, s.netCents]), name);
  }
  assert.deepEqual((await revenue(windows["first sale only (b starts exactly at the exclusive end)"])).map((r) => r.grossCents), [a.payment!.amountCents], "an order paid exactly at the exclusive end belongs to the next window");
  assert.deepEqual((await revenue(windows["second sale only (b starts exactly at the inclusive start)"])).map((r) => r.grossCents), [b.payment!.amountCents], "an order paid exactly at the inclusive start belongs to this window");
  // the unwindowed tile equals the report over all history
  const all = (await salesReport(t.db, everything)).summary;
  assert.deepEqual((await dashboardRevenue()).map((r) => r.totalCents), all.map((s) => s.netCents));
  assert.equal((await dashboardRevenue())[0].totalCents, a.payment!.amountCents - 3_000, "a: 100.00 - 30.00 = 70.00; b: 50.00 fully refunded = 0.00");
});

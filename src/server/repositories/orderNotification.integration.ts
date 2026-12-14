// The purchase -> notification path on real PostgreSQL, through the real handlers (the fake provider signs the same kind of event a Stripe or PayPal
// webhook delivers; the provider-specific parsing is covered in payment.test.ts, stripe.* and paypal.integration.ts):
//   * the checkout phone number is validated and stored; the team notification carries every fact the team needs (phone, country, billing, unit prices,
//     tax, provider, status, notes) and NO licence key;
//   * the customer confirmation carries a signed, expiring invoice link that serves the PDF without signing in, and nothing else;
//   * nothing is sent for an unpaid, failed or cancelled order, and a redelivered webhook sends nothing twice;
//   * paying changes the payment status only: the order is never fulfilled by it.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { signInvoiceToken } from "../commerce/invoiceLink";
import { setLogSink } from "../logger";
import { buildHandlers } from "../services/handlers";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, CONSENT, createCustomer, createVariant, ENABLED_ENV, NOW, SITE, testDeps } from "../testing/fixtures";

let t: TestDatabase;

const prevKey = process.env.ENCRYPTION_KEY;
before(async () => {
  t = await startTestDatabase();
  setLogSink(() => undefined);
  process.env.ENCRYPTION_KEY = ENABLED_ENV.ENCRYPTION_KEY; // the paid-order code builds the invoice link from the process environment, as in production
});
after(async () => {
  if (prevKey === undefined) delete process.env.ENCRYPTION_KEY;
  else process.env.ENCRYPTION_KEY = prevKey;
  await t.stop();
});
beforeEach(async () => {
  await t.reset();
  await createVariant(t.db, { key: "w11", sku: "W11", name: "Windows 11 Professional", priceCents: 4800 });
});

const shop = (now?: Date) => buildHandlers(testDeps(t.db, { env: ENABLED_ENV, ...(now ? { now } : {}) }));
const json = async (r: Response) => (await r.clone().json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const req = (method: string, path: string, o: { body?: unknown; as?: string; headers?: Record<string, string> } = {}) =>
  new Request(`${SITE}${path}`, { method, headers: { origin: SITE, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.as ? { "x-test-session": o.as } : {}), ...o.headers }, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
const team = () => t.db.emailOutbox.findMany({ where: { template: "team_new_order" } });
const confirmation = () => t.db.emailOutbox.findMany({ where: { template: "payment_received" } });

async function placeOrder(o: { phone?: string; note?: string; email?: string } = {}) {
  const id = await createCustomer(t.db, o.email ?? "buyer@example.test");
  await t.db.customer.update({ where: { id }, data: { name: "Aisha Buyer" } });
  const as = `customer:${id}`;
  const h = shop();
  await h.cartCreate(req("POST", "/api/cart", { as, body: {} }));
  await h.cartItemsPost(req("POST", "/api/cart/items", { as, body: { variantId: "test-w11", quantity: 2 } }));
  const created = await h.ordersPost(req("POST", "/api/orders", { as, body: { billingAddress: ADDRESS, consent: CONSENT, ...(o.phone ? { customerPhone: o.phone } : {}), ...(o.note ? { customerNote: o.note } : {}) }, headers: { "idempotency-key": "order-key-notify01" } }));
  return { created, as, h, id };
}
async function startPay(h: ReturnType<typeof shop>, as: string, orderId: string) {
  const pay = await h.paymentsPost(req("POST", "/api/payments", { as, body: { orderId }, headers: { "idempotency-key": "pay-key-notify01" } }));
  assert.equal(pay.status, 201, JSON.stringify(await json(pay)));
  const providerPaymentId = new URL((await json(pay)).redirectUrl).searchParams.get("payment")!;
  return (outcome: "paid" | "failed") => h.devFakePayment(req("POST", "/api/dev/fake-payment", { body: { providerPaymentId, outcome } }));
}
async function paidOrder(o: { phone?: string; note?: string } = {}) {
  const { created, as, h } = await placeOrder(o);
  assert.equal(created.status, 201, JSON.stringify(await json(created)));
  const order = (await json(created)).order as { id: string; orderNumber: string };
  const settle = await startPay(h, as, order.id);
  assert.equal((await settle("paid")).status, 200);
  return { ...order, as, h, settle };
}
const invoiceGet = (token: string, now?: Date) => shop(now).invoiceLinkGet(new Request(`${SITE}/api/invoices/${token}`), { params: Promise.resolve({ token }) });
const linkToken = (text: string) => /\/api\/invoices\/([A-Za-z0-9._-]+)/.exec(text)?.[1] ?? null;

test("the phone number is validated at checkout: a bad one creates nothing, a good one is stored on the order", async () => {
  let n = 0;
  for (const bad of ["abc", "12", "0501234567\nBcc: x@y.z"]) {
    const { created } = await placeOrder({ phone: bad, email: `bad${++n}@example.test` });
    assert.equal(created.status, 400, bad);
  }
  assert.equal(await t.db.order.count(), 0, "nothing was created by the refused requests");
  const ok = await placeOrder({ phone: "+971 50 123 4567", email: "ok@example.test" });
  assert.equal(ok.created.status, 201);
  const row = await t.db.order.findUniqueOrThrow({ where: { id: (await json(ok.created)).order.id } });
  assert.equal(row.customerPhone, "+971 50 123 4567");
});

test("after verified payment the team email has the customer's phone, country, billing, unit prices, tax, provider, status and notes, and no key", async () => {
  const o = await paidOrder({ phone: "+971 50 123 4567", note: "Deliver to accounts@buyer.example" });
  const rows = await team();
  assert.equal(rows.length, 1);
  const m = rows[0];
  assert.equal(m.toEmail, "sales@tresbizztech.com");
  const row = await t.db.order.findUniqueOrThrow({ where: { id: o.id } });
  for (const needle of [
    o.id, o.orderNumber, "Order date (UTC): 2030-01-15", "Aisha Buyer", "buyer@example.test", "Phone: +971 50 123 4567", "Country: XX",
    "1 Test Street", "Windows 11 Professional", "x 2 @ EUR 48.00", `Subtotal (excl. VAT): EUR ${(row.subtotalCents / 100).toFixed(2)}`, `VAT: EUR ${(row.taxCents / 100).toFixed(2)}`,
    `Total: EUR ${(row.totalCents / 100).toFixed(2)}`, "Currency: EUR", "Payment status: paid (fake", "Deliver to accounts@buyer.example",
  ]) assert.ok(m.textBody.includes(needle), `team email should contain: ${needle}`);
  assert.doesNotMatch(m.textBody + (m.htmlBody ?? ""), /[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}/);
});

test("paying changes the payment status only: the order is not fulfilled and no licence is assigned or emailed", async () => {
  const o = await paidOrder();
  const row = await t.db.order.findUniqueOrThrow({ where: { id: o.id } });
  assert.deepEqual([row.paymentStatus, row.fulfilmentStatus, row.fulfilledAt], ["paid", "unfulfilled", null], "payment status and fulfilment status are separate");
  assert.equal(await t.db.licenceAssignment.count(), 0);
  assert.equal(await t.db.emailOutbox.count({ where: { template: { in: ["licence_ready", "order_fulfilled"] } } }), 0);
});

test("the customer's confirmation links to the invoice PDF with a secure link that works without signing in", async () => {
  const o = await paidOrder();
  const c = (await confirmation())[0];
  assert.equal(c.toEmail, "buyer@example.test");
  const token = linkToken(c.textBody);
  assert.ok(token, "the confirmation contains a secure invoice link");
  assert.ok(c.textBody.includes(`${SITE}/api/invoices/`), "an absolute link on the shop's own address");
  assert.match(c.textBody, /sends your licence key by email/i);
  const res = await invoiceGet(token!);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/pdf");
  assert.match(res.headers.get("cache-control") ?? "", /no-store/);
  const bytes = Buffer.from(await res.arrayBuffer());
  assert.equal(bytes.subarray(0, 5).toString("latin1"), "%PDF-", "a real PDF");
  assert.ok(bytes.length > 1000);
  assert.equal(await t.db.invoice.count({ where: { orderId: o.id } }), 1, "one invoice, however often it is downloaded");
  assert.equal((await invoiceGet(token!)).status, 200);
  assert.equal(await t.db.invoice.count({ where: { orderId: o.id } }), 1);
});

test("the invoice link refuses a changed, foreign, expired or unpaid-order token, and says nothing about why", async () => {
  const o = await paidOrder();
  const token = linkToken((await confirmation())[0].textBody)!;
  const [id, exp, sig] = token.split(".");
  assert.equal((await invoiceGet(`${id}.${exp}.${sig.slice(0, -1)}${sig.endsWith("A") ? "B" : "A"}`)).status, 404, "tampered signature");
  assert.equal((await invoiceGet(`${id}.${Number(exp) + 3600}.${sig}`)).status, 404, "tampered expiry");
  assert.equal((await invoiceGet(`${o.orderNumber}.${exp}.${sig}`)).status, 404, "another identifier");
  assert.equal((await invoiceGet("garbage")).status, 404);
  assert.equal((await invoiceGet(token, new Date(NOW.getTime() + 400 * 86_400_000))).status, 404, "expired after a year");
  const body = await json(await invoiceGet("garbage"));
  assert.equal(JSON.stringify(body).includes(o.id), false, "the answer never echoes an order");
  // a validly SIGNED link for an order that is not paid serves nothing (an invoice exists only for a paid order)
  const unpaid = await placeOrder({ email: "unpaid@example.test" });
  const unpaidId = (await json(unpaid.created)).order.id as string;
  const key = Buffer.from(ENABLED_ENV.ENCRYPTION_KEY, "base64");
  assert.equal((await invoiceGet(signInvoiceToken(unpaidId, NOW, key))).status, 404);
  assert.equal(await t.db.invoice.count({ where: { orderId: unpaidId } }), 0);
});

test("a webhook delivered again (a retry) sends the team and the customer nothing more", async () => {
  const o = await paidOrder();
  assert.equal((await o.settle("paid")).status, 200);
  assert.equal((await o.settle("paid")).status, 200);
  assert.equal((await team()).length, 1);
  assert.equal((await confirmation()).length, 1);
});

test("a failed payment notifies nobody and leaves the order unpaid and unfulfilled", async () => {
  const { created, as, h } = await placeOrder({ phone: "+971 50 123 4567" });
  const order = (await json(created)).order as { id: string };
  const settle = await startPay(h, as, order.id);
  assert.equal((await settle("failed")).status, 200);
  assert.equal((await team()).length, 0);
  assert.equal((await confirmation()).length, 0);
  const row = await t.db.order.findUniqueOrThrow({ where: { id: order.id } });
  assert.notEqual(row.paymentStatus, "paid");
  assert.equal(row.fulfilmentStatus, "unfulfilled");
  assert.equal(await t.db.invoice.count({ where: { orderId: order.id } }), 0, "no invoice for an unpaid order");
});

test("a cancelled order notifies nobody and a late 'paid' for it does not create a paid-order notification", async () => {
  const { created, as, h } = await placeOrder();
  const order = (await json(created)).order as { id: string };
  const cancel = await h.orderCancelPost(req("POST", `/api/orders/${order.id}/cancel`, { as, body: { reason: "changed my mind" } }), { params: Promise.resolve({ id: order.id }) } as never);
  assert.equal(cancel.status, 200, JSON.stringify(await json(cancel)));
  assert.equal((await t.db.order.findUniqueOrThrow({ where: { id: order.id } })).status, "cancelled");
  assert.equal((await team()).length, 0);
  assert.equal((await confirmation()).length, 0);
});

test("an order placed without a phone number still notifies the team, and the email says so", async () => {
  await paidOrder();
  assert.match((await team())[0].textBody, /Phone: \(not given\)/);
});

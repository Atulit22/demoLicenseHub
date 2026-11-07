// Invoices and business settings on real PostgreSQL through the real handlers: an invoice is issued with the payment, numbers are sequential
// and gap-free under concurrent payments, the PDF goes only to the order's owner, an issued invoice cannot be changed, and it keeps the
// seller details it was issued with.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { buildAdminApi } from "../admin/api";
import { setLogSink } from "../logger";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, CONSENT, createCustomer, createVariant, ENABLED_ENV, SITE, testDeps } from "../testing/fixtures";
import { getInvoiceDocument } from "../repositories/business";
import { pdfSafe, renderInvoicePdf } from "../invoices/pdf";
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
  await t.db.businessSettings.upsert({ where: { id: "default" }, create: { id: "default" }, update: {} }); // reset() truncates the seeded row
  await t.db.adminUser.create({ data: { id: "test-admin", email: "root@example.test", name: "Test Root", role: "super_admin", status: "active", passwordHash: "x" } });
  await t.db.adminUser.create({ data: { id: "test-staff", email: "staff@example.test", name: "Test Staff", role: "admin", status: "active", passwordHash: "x" } });
});

const shop = () => buildHandlers(testDeps(t.db, { env: ENABLED_ENV }));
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
async function stock(n: number) {
  await createVariant(t.db, { key: "k1", sku: "K1-SKU", priceCents: 10_000 });
  const csv = ["product,license_key,region", ...Array.from({ length: n }, (_, i) => `K1-SKU,K1-KEY-${i + 1},`)].join("\n");
  assert.equal((await admin().licenceImport(req("POST", "/api/admin/licences/import", { body: { mode: "commit", format: "csv", content: csv } }))).status, 201);
}
async function placeAndStart(who: { as: string }, n: number) {
  await shop().cartCreate(req("POST", "/api/cart", { as: who.as, body: {} }));
  await shop().cartItemsPost(req("POST", "/api/cart/items", { as: who.as, body: { variantId: "test-k1", quantity: 1 } }));
  const o = (await json(await shop().ordersPost(req("POST", "/api/orders", { as: who.as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: { "idempotency-key": `order-key-${n}-0001` } })))).order;
  const pay = await json(await shop().paymentsPost(req("POST", "/api/payments", { as: who.as, body: { orderId: o.id }, headers: { "idempotency-key": `pay-key-${n}-0001` } })));
  return { order: o as { id: string; orderNumber: string }, providerPaymentId: new URL(pay.redirectUrl).searchParams.get("payment")! };
}
const settle = (providerPaymentId: string) => shop().devFakePayment(req("POST", "/api/dev/fake-payment", { body: { providerPaymentId, outcome: "paid" } }));
const invoice = (who: { as: string }, orderId: string) => shop().invoiceGet(req("GET", `/api/orders/${orderId}/invoice`, { as: who.as }), ctx({ id: orderId }));

test("paying issues the invoice in the same step; the owner downloads a PDF; others and unpaid orders get 404", async () => {
  await stock(2);
  await admin().settingsPatch(req("PATCH", "/api/admin/settings", { body: { legalName: "Example Trading Ltd", address: "1 Example Road\nExampletown", supportEmail: "help@example.test" } }));
  const alice = await buyer("alice@example.test");
  const mallory = await buyer("mallory@example.test");
  const { order, providerPaymentId } = await placeAndStart(alice, 1);
  assert.equal((await invoice(alice, order.id)).status, 404, "not paid yet: no invoice");
  assert.equal(await t.db.invoice.count(), 0);

  assert.equal((await settle(providerPaymentId)).status, 200);
  const inv = await t.db.invoice.findUniqueOrThrow({ where: { orderId: order.id } });
  assert.equal(inv.number, `INV-${new Date().getUTCFullYear()}-000001`.replace(String(new Date().getUTCFullYear()), String(inv.issuedAt.getUTCFullYear())));
  assert.equal((inv.seller as { legalName: string }).legalName, "Example Trading Ltd");

  const res = await invoice(alice, order.id);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/pdf");
  assert.match(res.headers.get("content-disposition") ?? "", /attachment; filename="invoice-INV-\d{4}-000001\.pdf"/);
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  const bytes = new Uint8Array(await res.arrayBuffer());
  assert.equal(new TextDecoder().decode(bytes.slice(0, 5)), "%PDF-");
  assert.equal((await invoice(mallory, order.id)).status, 404, "someone else's order");
  assert.equal((await shop().invoiceGet(req("GET", `/api/orders/${order.id}/invoice`), ctx({ id: order.id }))).status, 401, "anonymous");
  // the staff copy is the same invoice, not a new number
  assert.equal((await admin("test-staff", "admin").orderInvoiceGet(req("GET", `/api/admin/orders/${order.id}/invoice`), ctx({ id: order.id }))).status, 200);
  assert.equal(await t.db.invoice.count(), 1);
});

test("invoice numbers are sequential and gap-free when several payments settle at the same moment", async () => {
  await stock(6);
  const started = [];
  for (let i = 0; i < 6; i++) started.push(await placeAndStart(await buyer(`b${i}@example.test`), i));
  const results = await Promise.all(started.map((s) => settle(s.providerPaymentId)));
  assert.deepEqual(results.map((r) => r.status), [200, 200, 200, 200, 200, 200]);
  const numbers = (await t.db.invoice.findMany({ select: { number: true } })).map((r) => Number(r.number.slice(-6))).sort((a, b) => a - b);
  assert.deepEqual(numbers, [1, 2, 3, 4, 5, 6]);
  // replaying a paid webhook does not issue another
  assert.equal((await settle(started[0].providerPaymentId)).status, 200);
  assert.equal(await t.db.invoice.count(), 6);
});

test("an issued invoice cannot be changed or deleted, and keeps the seller details it was issued with", async () => {
  await stock(1);
  await admin().settingsPatch(req("PATCH", "/api/admin/settings", { body: { legalName: "Old Name Ltd" } }));
  const alice = await buyer("alice@example.test");
  const { order, providerPaymentId } = await placeAndStart(alice, 1);
  await settle(providerPaymentId);
  await admin().settingsPatch(req("PATCH", "/api/admin/settings", { body: { legalName: "New Name Ltd", invoicePrefix: "LH" } }));
  const doc = await getInvoiceDocument(t.db, order.id, alice.id, new Date());
  assert.equal(doc?.seller.legalName, "Old Name Ltd");
  assert.match(doc!.number, /^INV-/, "the prefix change applies to later invoices only");
  await assert.rejects(t.db.invoice.updateMany({ data: { number: "INV-HACKED" } }), /cannot be changed/);
  await assert.rejects(t.db.invoice.deleteMany({}), /cannot be changed/);
  // the document carries the order's own stored figures
  assert.deepEqual([doc!.order.subtotalCents, doc!.order.taxCents, doc!.order.totalCents], [10_000, 2_500, 12_500]);
  const pdf = await renderInvoicePdf(doc!);
  assert.ok(pdf.length > 1000);
});

test("an order paid before invoices existed gets one on first download, numbered then", async () => {
  await stock(1);
  const alice = await buyer("alice@example.test");
  const { order, providerPaymentId } = await placeAndStart(alice, 1);
  await settle(providerPaymentId);
  await t.db.$executeRawUnsafe(`ALTER TABLE "Invoice" DISABLE TRIGGER "Invoice_immutable"`);
  await t.db.invoice.deleteMany({}); // simulate history from before this feature
  await t.db.$executeRawUnsafe(`ALTER TABLE "Invoice" ENABLE TRIGGER "Invoice_immutable"`);
  assert.equal((await invoice(alice, order.id)).status, 200);
  assert.equal(await t.db.invoice.count(), 1);
});

test("settings: super admin edits (audited, validated); an admin can neither read nor change them", async () => {
  const patch = (body: unknown, a = admin()) => a.settingsPatch(req("PATCH", "/api/admin/settings", { body }));
  assert.equal((await patch({ supportEmail: "not-an-email" })).status, 400);
  assert.equal((await patch({ invoicePrefix: "bad prefix" })).status, 400);
  assert.equal((await patch({ lowStockThreshold: -1 })).status, 400);
  assert.equal((await patch({ surprise: true })).status, 400);
  assert.equal((await patch({ legalName: "Example Ltd", lowStockThreshold: 3 })).status, 200);
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "settings.update" } }), 1);
  assert.equal((await patch({ legalName: "Hijack Ltd" }, admin("test-staff", "admin"))).status, 403);
  assert.equal((await admin("test-staff", "admin").settings(req("GET", "/api/admin/settings"))).status, 403);
  const read = await json(await admin().settings(req("GET", "/api/admin/settings")));
  assert.deepEqual([read.data.legalName, read.data.lowStockThreshold], ["Example Ltd", 3]);
});

test("PDF text is made safe for the standard font instead of failing", () => {
  assert.equal(pdfSafe("Office “Pro” – 2024…"), 'Office "Pro" - 2024...');
  assert.equal(pdfSafe("€ café 日本"), "€ café ??");
});

test("sales report and CSV reflect only paid orders, dated when paid; CSV cells cannot start a formula", async () => {
  await stock(3);
  const a = await buyer("=cmd@example.test");
  const b = await buyer("b@example.test");
  const c = await buyer("c@example.test");
  const pa = await placeAndStart(a, 1);
  const pb = await placeAndStart(b, 2);
  await placeAndStart(c, 3); // started, never paid: must not count
  await settle(pa.providerPaymentId);
  await settle(pb.providerPaymentId);
  const staff = admin("test-staff", "admin"); // reports:read is held by admins too
  const res = await json(await staff.salesReport(req("GET", "/api/admin/reports/sales")));
  assert.equal(res.data.summary.length, 1);
  const s = res.data.summary[0];
  assert.deepEqual([s.currency, s.orders, s.units, s.grossCents, s.taxCents, s.refundedCents, s.netCents, s.averageOrderCents], ["EUR", 2, 2, 25_000, 5_000, 0, 25_000, 12_500]);
  assert.equal(res.data.topProducts[0].units, 2);
  const csvRes = await staff.salesCsv(req("GET", "/api/admin/reports/sales/csv"));
  assert.equal(csvRes.headers.get("content-type"), "text/csv; charset=utf-8");
  const lines = (await csvRes.text()).trim().split("\r\n");
  assert.equal(lines.length, 3, "header + two paid orders");
  assert.ok(lines.some((l) => l.includes(",'=cmd@example.test,")), "a cell starting with = is neutralised");
  // a range with nothing in it
  const empty = await json(await staff.salesReport(req("GET", "/api/admin/reports/sales?from=2001-01-01&to=2001-01-31")));
  assert.deepEqual(empty.data.summary, []);
});

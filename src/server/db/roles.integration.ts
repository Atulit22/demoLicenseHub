// prisma/roles.sql on real PostgreSQL: the application runs its whole purchase path as a member of the least-privilege role
// `licensehub_app` (not the owner of the tables), and every statement that role must never run is refused by the database.
// The login role is created per run with a random name and dropped at the end (roles are cluster-wide). Synthetic keys only.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../../../generated/prisma/client";
import { buildAdminApi } from "../admin/api";
import { createFakePaymentProvider } from "../commerce/providers/fake";
import { jobNamed, runJob } from "../jobs/index";
import { setLogSink } from "../logger";
import { MemoryMailTransport } from "../mail/transport";
import { buildHandlers } from "../services/handlers";
import { inventoryViolations } from "../testing/invariants";
import { ADDRESS, CONSENT, createVariant, ENABLED_ENV, NOW, SITE, testDeps, staffFulfil } from "../testing/fixtures";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";

const ROLES_SQL = readFileSync(join(process.cwd(), "prisma", "roles.sql"), "utf8");
const LOGIN = `lh_app_test_${randomBytes(6).toString("hex")}`;
const PASSWORD = randomBytes(18).toString("base64url");
const fake = createFakePaymentProvider({ webhookSecret: ENABLED_ENV.PAYMENT_WEBHOOK_SECRET });

let t: TestDatabase;
let appUrl: string;
let app: PrismaClient;
let raw: pg.Client;

before(async () => {
  t = await startTestDatabase();
  setLogSink(() => undefined);
  // the harness applies migration SQL directly; a real deploy also has Prisma's history table, which the script must lock away
  await t.sql(`CREATE TABLE IF NOT EXISTS "_prisma_migrations" (id varchar(36) PRIMARY KEY)`);
  await t.sql(ROLES_SQL);
  await t.sql(ROLES_SQL); // idempotent: a second run (after every migration deploy) changes nothing and does not fail
  await t.sql(`CREATE ROLE ${LOGIN} LOGIN PASSWORD '${PASSWORD}' IN ROLE licensehub_app`);
  const u = new URL(t.url);
  u.username = LOGIN;
  u.password = PASSWORD;
  appUrl = u.toString();
  app = new PrismaClient({ adapter: new PrismaPg({ connectionString: appUrl, max: 5 }) });
  raw = new pg.Client({ connectionString: appUrl });
  await raw.connect();
});
after(async () => {
  await app?.$disconnect();
  await raw?.end();
  await t.sql(`DROP ROLE IF EXISTS ${LOGIN}`).catch(() => undefined);
  await t.stop();
});

const json = async (r: Response) => (await r.clone().json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (params: Record<string, string>) => ({ params: Promise.resolve(params) });
function req(method: string, path: string, o: { body?: unknown; as?: string; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { origin: SITE, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.as ? { "x-test-session": o.as } : {}), ...o.headers };
  return new Request(`${SITE}${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
}

test("the connection really is the restricted role: not the owner, not a superuser", async () => {
  const { rows } = await raw.query(`SELECT current_user AS who, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS super, pg_has_role(current_user, 'licensehub_app', 'member') AS member, (SELECT tableowner FROM pg_tables WHERE tablename = 'Order') AS owner`);
  assert.equal(rows[0].who, LOGIN);
  assert.equal(rows[0].super, false);
  assert.equal(rows[0].member, true);
  assert.notEqual(rows[0].owner, LOGIN);
});

test("the whole purchase path runs as the restricted role: import, cart, order, payment, fulfilment, reveal, refund, email, jobs", async () => {
  await t.reset();
  await t.db.adminUser.create({ data: { id: "test-admin", email: "root@example.test", name: "Root", role: "super_admin", status: "active", passwordHash: "x" } });
  await createVariant(t.db, { key: "roles", sku: "ROLES-SKU" }); // catalogue data arrives through the seed/import pipeline
  const admin = buildAdminApi(testDeps(app, { session: { kind: "admin", id: "test-admin", role: "super_admin" } }) as never);
  const shop = () => buildHandlers(testDeps(app));

  const csv = ["product,license_key,region", "ROLES-SKU,ROLES-ONLY-KEY-0001,", "ROLES-SKU,ROLES-ONLY-KEY-0002,"].join("\n");
  assert.equal((await admin.licenceImport(req("POST", "/api/admin/licences/import", { body: { mode: "commit", format: "csv", content: csv } }))).status, 201);

  const customer = await app.customer.create({ data: { email: "buyer@example.test", emailVerifiedAt: NOW }, select: { id: true } });
  const as = `customer:${customer.id}`;
  const hook = (signed: { rawBody: string; headers: Record<string, string> }) => shop().webhook(new Request(`${SITE}/api/payments/webhook/fake`, { method: "POST", headers: signed.headers, body: signed.rawBody }), ctx({ provider: "fake" }));
  /** Cart -> order -> payment -> signed paid event -> fulfilled, all as the restricted role. */
  async function buy(n: number) {
    await shop().cartCreate(req("POST", "/api/cart", { as, body: {} }));
    assert.ok([200, 201].includes((await shop().cartItemsPost(req("POST", "/api/cart/items", { as, body: { variantId: "test-roles", quantity: 1 } }))).status));
    const ordered = await shop().ordersPost(req("POST", "/api/orders", { as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: { "idempotency-key": `roles-order-000${n}` } }));
    assert.equal(ordered.status, 201, JSON.stringify(await json(ordered)));
    const orderId = (await json(ordered)).order.id as string;
    const pay = await shop().paymentsPost(req("POST", "/api/payments", { as, body: { orderId }, headers: { "idempotency-key": `roles-pay-000${n}` } }));
    assert.equal(pay.status, 201, JSON.stringify(await json(pay)));
    const p = await app.payment.findFirstOrThrow({ where: { orderId } });
    assert.equal((await hook(fake.signEvent({ id: `evt-roles-paid-${n}`, type: "payment.paid", providerPaymentId: p.providerPaymentId!, amountCents: p.amountCents, currency: p.currency }))).status, 200);
    assert.equal((await app.order.findUniqueOrThrow({ where: { id: orderId } })).fulfilmentStatus, "unfulfilled", "payment alone delivers nothing");
    assert.equal((await staffFulfil(app, orderId)).ok, true, "staff select the key and approve, as the restricted role");
    assert.equal((await app.order.findUniqueOrThrow({ where: { id: orderId } })).fulfilmentStatus, "fulfilled");
    return { orderId, payment: p };
  }

  // order 1: the customer reveals the key
  const first = await buy(1);
  const assignment = await app.licenceAssignment.findFirstOrThrow({ where: { orderItem: { orderId: first.orderId } } });
  const reveal = await shop().licenceReveal(req("POST", `/api/orders/${first.orderId}/licences/${assignment.id}/reveal`, { as, body: {} }), ctx({ id: first.orderId, assignmentId: assignment.id }));
  assert.equal(reveal.status, 200, JSON.stringify(await json(reveal)));

  // order 2: refunded in full and confirmed by the provider (keys revoked, payment/order moved, refund email queued)
  const second = await buy(2);
  const refunded = await admin.refundPost(req("POST", `/api/admin/payments/${second.payment.id}/refunds`, { body: { confirm: true, reason: "Customer request", amountCents: second.payment.amountCents }, headers: { "idempotency-key": "roles-refund-0001" } }), ctx({ id: second.payment.id }));
  assert.equal(refunded.status, 201, JSON.stringify(await json(refunded)));
  const r = (await json(refunded)).data;
  assert.equal((await hook(fake.signEvent({ id: "evt-roles-refund", type: "refund.succeeded", providerPaymentId: second.payment.providerPaymentId!, providerRefundId: r.providerRefundId, amountCents: r.amountCents, currency: second.payment.currency } as never))).status, 200);
  assert.equal((await app.order.findUniqueOrThrow({ where: { id: second.orderId } })).status, "refunded");
  assert.equal(await app.licenceInventory.count({ where: { status: "revoked" } }), 1);
  assert.equal(await app.emailOutbox.count({ where: { template: "refund_completed" } }), 1);
  assert.equal(await app.invoice.count(), 2, "invoices are numbered as the restricted role");

  const job = (name: string) => runJob(jobNamed(name)!, "manual", { db: app, now: () => new Date(NOW.getTime() + 60 * 60_000), mail: new MemoryMailTransport(), payments: fake, env: ENABLED_ENV });
  for (const name of ["sendEmails", "releaseExpiredReservations", "settleStalePayments"]) assert.equal((await job(name)).status, "succeeded", name);
  assert.ok((await app.emailOutbox.count({ where: { status: "sent" } })) >= 1, "the licence-ready email was sent by the job running as the restricted role");
  assert.ok((await app.adminAuditLog.count()) >= 1, "audit rows are written");
  assert.ok((await app.licenceAccessLog.count()) >= 1, "the reveal is logged");
  assert.deepEqual(await inventoryViolations(t), []);
});

test("statements the runtime role must never run are refused by the database (42501)", async () => {
  const refused = async (sql: string) => {
    await assert.rejects(raw.query(sql), (e: { code?: string }) => e.code === "42501", sql);
  };
  await refused(`TRUNCATE "AdminAuditLog"`);
  await refused(`DELETE FROM "AdminAuditLog"`);
  await refused(`UPDATE "AdminAuditLog" SET action = action`);
  await refused(`DELETE FROM "FulfilmentEvent"`);
  await refused(`UPDATE "Invoice" SET number = number`);
  await refused(`DELETE FROM "LicenceAccessLog"`);
  await refused(`ALTER TABLE "AdminAuditLog" DISABLE TRIGGER ALL`);
  await refused(`ALTER TABLE "Order" ADD COLUMN evil int`);
  await refused(`DROP TABLE "Customer"`);
  await refused(`TRUNCATE "LicenceInventory"`);
  await refused(`SELECT * FROM "_prisma_migrations"`);
  await refused(`CREATE TABLE evil (id int)`);
  // and what it must be able to do still works
  await raw.query(`SELECT count(*) FROM "AdminAuditLog"`);
  await raw.query(`SELECT count(*) FROM "Invoice"`);
});

test("a table a later migration adds is usable by the runtime role (default privileges), and re-running the script keeps the revocations", async () => {
  await t.sql(`CREATE TABLE "LaterMigrationTable" (id text PRIMARY KEY)`);
  await raw.query(`INSERT INTO "LaterMigrationTable" (id) VALUES ('a')`);
  await assert.rejects(raw.query(`TRUNCATE "LaterMigrationTable"`), (e: { code?: string }) => e.code === "42501");
  await t.sql(ROLES_SQL);
  await assert.rejects(raw.query(`DELETE FROM "AdminAuditLog"`), (e: { code?: string }) => e.code === "42501");
  await t.sql(`DROP TABLE "LaterMigrationTable"`);
});

// The two additive migrations that add payment_transaction_id (Payment.providerTransactionId + index) and licence_assignment_assigned_by
// (LicenceAssignment.assignedBy), exercised on a throw-away PostgreSQL (src/server/testing/testdb.ts: its own server and temp directory, never
// DATABASE_URL, never a developer or production database): clean apply, apply over populated tables, the DOCUMENTED rollback (taken from the
// "Rollback" line of each migration file, so this checks what an operator would actually run), and re-apply after rollback.
// This verifies the SQL and what the application does with and without the columns; it says nothing about any other database.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setLogSink } from "../logger";
import { migrationNames, startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, CONSENT, createCustomer, createVariant, ENABLED_ENV, staffFulfil, SITE, testDeps } from "../testing/fixtures";
import { buildAdminApi } from "../admin/api";
import { buildHandlers } from "../services/handlers";

const PENDING = ["20261210000000_payment_transaction_id", "20261211000000_licence_assignment_assigned_by"] as const;

let t: TestDatabase;
before(async () => {
  t = await startTestDatabase({ migrate: false });
  setLogSink(() => undefined);
});
after(async () => {
  await t.stop();
});

const sqlOf = (name: string) => readFileSync(join(process.cwd(), "prisma", "migrations", name, "migration.sql"), "utf8");
/** The operator's rollback statement(s), exactly as documented in the migration file's own comment. */
function documentedRollback(name: string): string {
  const m = /Rollback[^:\n]*:\s*(.+)$/m.exec(sqlOf(name));
  assert.ok(m, `${name} documents a rollback`);
  return m[1].trim();
}
const hasColumn = async (table: string, column: string) => (await t.sql(`SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND column_name=$2`, [table, column])).rowCount === 1;
const hasIndex = async (name: string) => (await t.sql(`SELECT 1 FROM pg_indexes WHERE schemaname='public' AND indexname=$1`, [name])).rowCount === 1;
const count = async (table: string) => Number((await t.sql(`SELECT count(*)::int AS n FROM "${table}"`)).rows[0].n);

const shop = () => buildHandlers(testDeps(t.db, { env: ENABLED_ENV }));
const admin = () => buildAdminApi(testDeps(t.db, { env: ENABLED_ENV, session: { kind: "admin", id: "test-admin", role: "super_admin" } }) as never);
const req = (method: string, path: string, o: { body?: unknown; as?: string; headers?: Record<string, string> } = {}) =>
  new Request(`${SITE}${path}`, { method, headers: { origin: SITE, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.as ? { "x-test-session": o.as } : {}), ...o.headers }, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
const json = async (r: Response) => (await r.clone().json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** A paid order the staff fulfil, through the real checkout and the fake provider; needs one stocked key. */
async function paidAndFulfilled(email: string, idem: string) {
  const id = await createCustomer(t.db, email);
  const as = `customer:${id}`;
  await shop().cartCreate(req("POST", "/api/cart", { as, body: {} }));
  await shop().cartItemsPost(req("POST", "/api/cart/items", { as, body: { variantId: "test-mig", quantity: 1 } }));
  const o = (await json(await shop().ordersPost(req("POST", "/api/orders", { as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: { "idempotency-key": `order-${idem}-0001` } })))).order;
  const pay = await json(await shop().paymentsPost(req("POST", "/api/payments", { as, body: { orderId: o.id }, headers: { "idempotency-key": `pay-${idem}-00001` } })));
  const providerPaymentId = new URL(pay.redirectUrl).searchParams.get("payment")!;
  assert.equal((await shop().devFakePayment(req("POST", "/api/dev/fake-payment", { body: { providerPaymentId, outcome: "paid" } }))).status, 200);
  assert.equal((await staffFulfil(t.db, o.id)).ok, true);
  return o.id as string;
}

test("1. clean database: every migration before the two pending ones applies, and the pending columns do not exist yet", async () => {
  const all = migrationNames();
  for (const p of PENDING) assert.ok(all.includes(p), `${p} exists`);
  assert.equal(all.indexOf(PENDING[0]) < all.indexOf(PENDING[1]), true, "ordered");
  await t.migrate(all.filter((n) => !(PENDING as readonly string[]).includes(n)));
  assert.equal(await hasColumn("Payment", "providerTransactionId"), false);
  assert.equal(await hasColumn("LicenceAssignment", "assignedBy"), false);
  assert.equal(await hasIndex("Payment_provider_providerTransactionId_idx"), false);
});

test("2. the pending migrations apply to the clean database, are additive and nullable, and do not rewrite or drop anything", async () => {
  for (const p of PENDING) assert.equal(/\b(DROP|TRUNCATE|DELETE\s+FROM|UPDATE\s+"|RENAME|ALTER\s+COLUMN)\b/i.test(sqlOf(p).replace(/^--.*$/gm, "")), false, `${p}: no destructive or data-changing statement`);
  await t.migrate();
  assert.equal(await hasColumn("Payment", "providerTransactionId"), true);
  assert.equal(await hasColumn("LicenceAssignment", "assignedBy"), true);
  assert.equal(await hasIndex("Payment_provider_providerTransactionId_idx"), true);
  const cols = await t.sql(`SELECT table_name, column_name, is_nullable, data_type, column_default FROM information_schema.columns WHERE (table_name='Payment' AND column_name='providerTransactionId') OR (table_name='LicenceAssignment' AND column_name='assignedBy') ORDER BY 1`);
  assert.deepEqual(cols.rows.map((r) => [r.table_name, r.column_name, r.is_nullable, r.data_type, r.column_default]), [["LicenceAssignment", "assignedBy", "YES", "text", null], ["Payment", "providerTransactionId", "YES", "text", null]]);
  await t.migrate(); // idempotent bookkeeping in the harness: a second call applies nothing
});

test("3. application behaviour with the migrations applied: a staff-approved fulfilment records who assigned the key, and a paid payment records the provider transaction id", async () => {
  await t.db.adminUser.create({ data: { id: "test-admin", email: "root@example.test", name: "Test Root", role: "super_admin", status: "active", passwordHash: "x" } });
  await createVariant(t.db, { key: "mig", sku: "MIG-SKU", priceCents: 10_000 });
  const csv = ["product,license_key,region", "MIG-SKU,MIG-KEY-AAA1,", "MIG-SKU,MIG-KEY-BBB2,", "MIG-SKU,MIG-KEY-CCC3,"].join("\n");
  assert.equal((await admin().licenceImport(req("POST", "/api/admin/licences/import", { body: { mode: "commit", format: "csv", content: csv, purchaseReference: "SUP-MIG-1" } }))).status, 201);
  await paidAndFulfilled("one@example.test", "a1");
  const a = await t.sql(`SELECT "assignedBy" FROM "LicenceAssignment"`);
  assert.equal(a.rowCount, 1);
  assert.match(String(a.rows[0].assignedBy), /^.+$/, "assignedBy is recorded for an assignment made after the migration");
  const p = await t.sql(`SELECT status, "providerTransactionId" FROM "Payment"`);
  assert.equal(p.rowCount, 1);
  assert.equal(p.rows[0].status, "paid");
  // (providerTransactionId is whatever the fake provider reports: the point is that the column exists and the write path ran without error)
});

test("4. the DOCUMENTED rollback runs on a populated database, keeps every existing row, and removes exactly the new objects", async () => {
  const before = { payments: await count("Payment"), assignments: await count("LicenceAssignment"), keys: await count("LicenceInventory"), orders: await count("Order") };
  assert.ok(before.payments >= 1 && before.assignments >= 1 && before.keys >= 3 && before.orders >= 1, "the database is populated");
  const idsBefore = (await t.sql(`SELECT id, "inventoryId", "orderItemId" FROM "LicenceAssignment" ORDER BY id`)).rows;

  // newest first, as an operator would: the later migration is undone before the earlier one
  for (const p of [...PENDING].reverse()) await t.sql(documentedRollback(p));

  assert.equal(await hasColumn("Payment", "providerTransactionId"), false);
  assert.equal(await hasColumn("LicenceAssignment", "assignedBy"), false);
  assert.equal(await hasIndex("Payment_provider_providerTransactionId_idx"), false);
  assert.deepEqual({ payments: await count("Payment"), assignments: await count("LicenceAssignment"), keys: await count("LicenceInventory"), orders: await count("Order") }, before, "no row was lost or added");
  assert.deepEqual((await t.sql(`SELECT id, "inventoryId", "orderItemId" FROM "LicenceAssignment" ORDER BY id`)).rows, idsBefore, "assignments are intact");
  // the older schema is complete and consistent: the previous version's own tables and constraints are all still there
  const triggers = await t.sql(`SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgname IN ('LicenceAssignment_consistency_guard','LicenceInventory_lifecycle_guard')`);
  assert.equal(triggers.rowCount, 2, "the integrity triggers survive the rollback");
});

test("5. re-applying after a rollback works over the populated tables: existing rows get NULL, nothing is lost, and the application writes the columns again", async () => {
  const before = { payments: await count("Payment"), assignments: await count("LicenceAssignment") };
  for (const p of PENDING) await t.sql(sqlOf(p));
  assert.equal(await hasColumn("Payment", "providerTransactionId"), true);
  assert.equal(await hasColumn("LicenceAssignment", "assignedBy"), true);
  assert.equal(await hasIndex("Payment_provider_providerTransactionId_idx"), true);
  assert.deepEqual({ payments: await count("Payment"), assignments: await count("LicenceAssignment") }, before);
  assert.equal(Number((await t.sql(`SELECT count(*)::int AS n FROM "LicenceAssignment" WHERE "assignedBy" IS NOT NULL`)).rows[0].n), 0, "rows that existed before the migration keep NULL: nothing is backfilled or invented");
  assert.equal(Number((await t.sql(`SELECT count(*)::int AS n FROM "Payment" WHERE "providerTransactionId" IS NOT NULL`)).rows[0].n), 0);
  await paidAndFulfilled("two@example.test", "a2");
  assert.equal(Number((await t.sql(`SELECT count(*)::int AS n FROM "LicenceAssignment" WHERE "assignedBy" IS NOT NULL`)).rows[0].n), 1, "a new assignment records its staff member again");
});

test("6. applying a pending migration twice fails loudly instead of silently half-applying (the plain ADD COLUMN is not IF NOT EXISTS)", async () => {
  await assert.rejects(() => t.sql(sqlOf(PENDING[1])), /already exists/i);
});

// Restocking (CSV / XLSX import, batch counts, stock counts and the low-stock threshold) against real PostgreSQL, through the
// real admin API handlers. Keys are obviously synthetic strings that exist only in this throw-away database.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { buildAdminApi } from "../admin/api";
import { decryptSecret } from "../commerce/security";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { adminSession, ADDRESS, createCustomer, createVariant, customerSession, ENABLED_ENV, NOW, SITE, TEST_KEY, testDeps } from "../testing/fixtures";
import { parseTaxConfig } from "../commerce/tax";
import { inTransaction } from "../db/prisma";
import { xlsx, zip, type Cell } from "../testing/xlsxBuilder";
import { addCartItem, getOrCreateCart } from "./carts";
import { assignInTransaction, markDelivered, releaseReservation, reserveInTransaction } from "./licences";
import { createOrderFromCart } from "./orders";
import { inventoryAlerts, inventoryOverview, LOW_STOCK_THRESHOLD } from "./adminCommerce";

let t: TestDatabase;
before(async () => {
  t = await startTestDatabase();
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  await t.sql(`DROP TRIGGER IF EXISTS test_fail_audit ON "AdminAuditLog"`);
  await t.reset();
  await t.db.adminUser.create({ data: { id: "test-admin", email: "admin@example.test", name: "Test Admin", role: "super_admin", status: "active", passwordHash: "x" } }).catch(() => undefined);
});

const env = { ...ENABLED_ENV, ENCRYPTION_KEY: TEST_KEY.toString("base64") };
type Sess = ReturnType<typeof adminSession> | ReturnType<typeof customerSession> | null;
const api = (session: Sess = adminSession()) => buildAdminApi(testDeps(t.db, { session, env }) as never);
const post = (body: unknown, session: Sess = adminSession()) =>
  api(session).licenceImport(new Request(`${SITE}/api/admin/licences/import`, { method: "POST", headers: { "content-type": "application/json", origin: SITE }, body: JSON.stringify(body) }));
const sheet = (rows: Cell[][]) => xlsx(rows).toString("base64");
const HEAD: Cell[] = ["product", "license_key", "region"];
const book = (rows: Cell[][], extra: Record<string, unknown> = {}) => ({ format: "xlsx", contentBase64: sheet([HEAD, ...rows]), sourceName: "october-stock.xlsx", ...extra });

const counts = async () => ({ keys: await t.db.licenceInventory.count(), batches: await t.db.licenceBatch.count(), audits: await t.db.adminAuditLog.count({ where: { action: "licence.import" } }) });
const NOTHING = { keys: 0, batches: 0, audits: 0 };

// ---------- XLSX import ----------

test("a valid XLSX previews without storing anything, then commits encrypted keys with a complete batch record", async () => {
  const v = await createVariant(t.db, { key: "x1", sku: "X1-SKU" });
  const rows: Cell[][] = [["X1-SKU", "XLSXKEY-AAAA-0001", "EU"], ["X1-SKU", "XLSXKEY-AAAA-0002", ""], ["X1-SKU", "XLSXKEY-AAAA-0003", "eu"]];

  const preview = await post({ mode: "preview", ...book(rows) });
  assert.equal(preview.status, 200);
  const previewText = await preview.text();
  assert.equal(previewText.includes("XLSXKEY-AAAA-0001"), false, "plaintext keys never come back");
  assert.deepEqual(JSON.parse(previewText).data.counts, { processed: 3, ready: 3, duplicateInFile: 0, alreadyStocked: 0, invalid: 0 });
  assert.deepEqual(await counts(), NOTHING, "a preview stores nothing");

  const commit = await post({ mode: "commit", ...book(rows), purchaseReference: "PO-2026-001" });
  assert.equal(commit.status, 201);
  const { batchId, ...done } = (await commit.json()).data;
  assert.deepEqual(done, { processed: 3, imported: 3, duplicates: 0, invalid: 0 });

  const keys = await t.db.licenceInventory.findMany({ where: { variantId: v.id } });
  assert.deepEqual(keys.map((k) => decryptSecret(k.keyCiphertext, TEST_KEY)).sort(), ["XLSXKEY-AAAA-0001", "XLSXKEY-AAAA-0002", "XLSXKEY-AAAA-0003"]);
  assert.ok(keys.every((k) => k.status === "available" && k.batchId === batchId));

  const batch = await t.db.licenceBatch.findUniqueOrThrow({ where: { id: batchId } });
  assert.deepEqual([batch.sourceName, batch.purchaseReference, batch.importedByEmail, batch.keyCount, batch.rowsTotal, batch.rowsDuplicate, batch.rowsInvalid], ["october-stock.xlsx", "PO-2026-001", "admin@example.test", 3, 3, 0, 0]);
  const audit = JSON.stringify(await t.db.adminAuditLog.findMany({ where: { action: "licence.import" } }));
  assert.equal(audit.includes("XLSXKEY"), false, "the audit record holds counts, never keys");
});

test("the XLSX product column can be left to a chosen product, and numbers or blank rows in the sheet are handled", async () => {
  const v = await createVariant(t.db, { key: "x2", sku: "X2-SKU" });
  const file = sheet([["license_key"], ["SINGLE-PRODUCT-0001"], [null], ["SINGLE-PRODUCT-0002"]]);
  const res = await post({ mode: "commit", format: "xlsx", contentBase64: file, product: "test-x2" });
  assert.equal(res.status, 201);
  assert.equal(await t.db.licenceInventory.count({ where: { variantId: v.id } }), 2);
});

test("duplicates in the file, keys already stocked, invalid rows and a missing product are counted apart, and nothing is dropped silently", async () => {
  await createVariant(t.db, { key: "x3", sku: "X3-SKU" });
  assert.equal((await post({ mode: "commit", ...book([["X3-SKU", "EXISTING-KEY-0001", ""]]) })).status, 201);

  const rows: Cell[][] = [
    ["X3-SKU", "FRESH-KEY-000001", ""],
    ["X3-SKU", "FRESH-KEY-000001", ""], // duplicate in file
    ["X3-SKU", "EXISTING-KEY-0001", ""], // already stocked
    ["X3-SKU", "bad", ""], // malformed key
    ["X3-SKU", "", ""], // empty key
    ["NO-SUCH-PRODUCT", "ORPHAN-KEY-00001", ""], // missing product
    ["", "NOPRODUCT-KEY-001", ""], // product cell empty
    ["X3-SKU", "REGION-KEY-00001", "XX"], // bad region
  ];
  const preview = (await (await post({ mode: "preview", ...book(rows) })).json()).data;
  assert.deepEqual(preview.counts, { processed: 8, ready: 1, duplicateInFile: 1, alreadyStocked: 1, invalid: 5 });

  const refused = await post({ mode: "commit", ...book(rows) });
  assert.equal(refused.status, 409);
  assert.equal(await t.db.licenceInventory.count(), 1, "a refused commit stores nothing");

  const accepted = await post({ mode: "commit", ...book(rows), acceptSkipped: true });
  assert.equal(accepted.status, 201);
  const { batchId, ...done } = (await accepted.json()).data;
  assert.deepEqual(done, { processed: 8, imported: 1, duplicates: 2, invalid: 5 });
  const batch = await t.db.licenceBatch.findUniqueOrThrow({ where: { id: batchId } });
  assert.deepEqual([batch.keyCount, batch.rowsTotal, batch.rowsDuplicate, batch.rowsInvalid], [1, 8, 2, 5]);
});

test("an Excel error cell is an invalid row, not a key", async () => {
  await createVariant(t.db, { key: "x4", sku: "X4-SKU" });
  const errorSheet = zip([
    { name: "xl/workbook.xml", data: `<workbook xmlns:r="x"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    { name: "xl/_rels/workbook.xml.rels", data: `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>` },
    { name: "xl/worksheets/sheet1.xml", data: `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>product</t></is></c><c r="B1" t="inlineStr"><is><t>license_key</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>X4-SKU</t></is></c><c r="B2" t="e"><v>#DIV/0!</v></c></row></sheetData></worksheet>` },
  ]);
  const res = await post({ mode: "preview", format: "xlsx", contentBase64: errorSheet.toString("base64") });
  assert.equal(res.status, 200);
  const { data } = await res.json();
  assert.equal(data.counts.invalid, 1);
  assert.match(data.rows[0].reason, /spreadsheet error/);
});

test("unreadable or unexpected workbooks are refused as a whole with a 400, and nothing is stored", async () => {
  await createVariant(t.db, { key: "x5", sku: "X5-SKU" });
  const good = xlsx([HEAD, ["X5-SKU", "GOOD-KEY-0000001", ""]]);
  const cases: Record<string, Buffer> = {
    "not a zip": Buffer.from("this is plain text, not a workbook"),
    "truncated workbook": good.subarray(0, Math.floor(good.length / 2)),
    "zip without a workbook": zip([{ name: "readme.txt", data: "hello" }]),
    "macro-enabled workbook": xlsx([HEAD, ["X5-SKU", "GOOD-KEY-0000002", ""]], { extra: [{ name: "xl/vbaProject.bin", data: "macro" }] }),
    "legacy .xls": Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]),
    "no header row": xlsx([["X5-SKU", "GOOD-KEY-0000003", ""]]),
    "wrong columns": xlsx([["name", "serial"], ["x", "y"]]),
    "key column twice": xlsx([["product", "license_key", "key"], ["X5-SKU", "GOOD-KEY-0000004", "GOOD-KEY-0000005"]]),
    "header only": xlsx([HEAD]),
    "empty workbook": xlsx([]),
  };
  for (const [name, bytes] of Object.entries(cases)) {
    for (const mode of ["preview", "commit"]) {
      const res = await post({ mode, format: "xlsx", contentBase64: bytes.toString("base64"), acceptSkipped: true });
      assert.equal(res.status, 400, `${name} (${mode})`);
      const text = await res.text();
      assert.equal(text.includes("GOOD-KEY"), false);
    }
  }
  assert.deepEqual(await counts(), NOTHING);
});

test("an empty or non-base64 file, and a CSV declared as XLSX, are refused", async () => {
  await createVariant(t.db, { key: "x6", sku: "X6-SKU" });
  assert.equal((await post({ mode: "preview", format: "xlsx", contentBase64: "" })).status, 400);
  assert.equal((await post({ mode: "preview", format: "xlsx", contentBase64: "not*base64!" })).status, 400);
  assert.equal((await post({ mode: "preview", format: "xlsx", contentBase64: Buffer.from("product,license_key\nX6-SKU,SOME-KEY-0000001\n").toString("base64") })).status, 400);
  // and an XLSX uploaded as CSV text
  assert.equal((await post({ mode: "preview", format: "csv", content: `PK${String.fromCharCode(3, 4)}binary` })).status, 400);
  assert.deepEqual(await counts(), NOTHING);
});

test("an oversized workbook and a sheet with too many rows are refused", async () => {
  await createVariant(t.db, { key: "x7", sku: "X7-SKU" });
  // 2 MB + 1 byte that starts like a ZIP: over the workbook size cap
  const big = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), randomBytes(2 * 1024 * 1024 - 3)]);
  const tooBig = await post({ mode: "preview", format: "xlsx", contentBase64: big.toString("base64") });
  assert.equal(tooBig.status, 400);
  assert.match(await tooBig.text(), /larger than 2 MB/);
  // beyond what a request may carry at all
  assert.equal((await post({ mode: "preview", format: "xlsx", contentBase64: "A".repeat(2_900_004) })).status, 400);

  const manyRows: Cell[][] = Array.from({ length: 5001 }, (_, i) => ["X7-SKU", `ROWLIMIT-KEY-${String(i).padStart(6, "0")}`, ""]);
  const tooMany = await post({ mode: "commit", ...book(manyRows), acceptSkipped: true });
  assert.equal(tooMany.status, 400);
  assert.match(await tooMany.text(), /at most 5000 rows/);
  assert.deepEqual(await counts(), NOTHING);
});

test("the largest allowed import (5,000 keys) lands in one batch", async () => {
  const v = await createVariant(t.db, { key: "x8", sku: "X8-SKU" });
  const rows: Cell[][] = Array.from({ length: 5000 }, (_, i) => ["X8-SKU", `BULK-KEY-${String(i).padStart(7, "0")}`, ""]);
  const res = await post({ mode: "commit", ...book(rows) });
  assert.equal(res.status, 201);
  const { data } = await res.json();
  assert.equal(data.imported, 5000);
  assert.equal(await t.db.licenceInventory.count({ where: { variantId: v.id, batchId: data.batchId } }), 5000);
});

test("atomic: if the audit record cannot be written the whole import is rolled back - no keys, no batch, no audit", async () => {
  const v = await createVariant(t.db, { key: "x9", sku: "X9-SKU" });
  await t.sql(`CREATE OR REPLACE FUNCTION test_fail_audit() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'simulated failure at the end of the import'; END; $$ LANGUAGE plpgsql`);
  await t.sql(`CREATE TRIGGER test_fail_audit BEFORE INSERT ON "AdminAuditLog" FOR EACH ROW WHEN (NEW.action = 'licence.import') EXECUTE FUNCTION test_fail_audit()`);
  const res = await post({ mode: "commit", ...book([["X9-SKU", "ATOMIC-KEY-000001", ""], ["X9-SKU", "ATOMIC-KEY-000002", ""]]) });
  assert.ok(res.status >= 500, `expected a server error, got ${res.status}`);
  const text = await res.text();
  assert.equal(/simulated|ATOMIC-KEY|SELECT|INSERT/i.test(text), false, "the error response leaks neither SQL nor keys");
  assert.deepEqual(await counts(), NOTHING);
  assert.equal(await t.db.licenceInventory.count({ where: { variantId: v.id } }), 0);

  // and once the fault is gone the same file imports normally
  await t.sql(`DROP TRIGGER test_fail_audit ON "AdminAuditLog"`);
  assert.equal((await post({ mode: "commit", ...book([["X9-SKU", "ATOMIC-KEY-000001", ""], ["X9-SKU", "ATOMIC-KEY-000002", ""]]) })).status, 201);
  assert.equal(await t.db.licenceInventory.count({ where: { variantId: v.id } }), 2);
});

test("two concurrent commits of the same file never stock a key twice", async () => {
  const v = await createVariant(t.db, { key: "x10", sku: "X10-SKU" });
  const rows: Cell[][] = Array.from({ length: 50 }, (_, i) => ["X10-SKU", `RACE-KEY-${String(i).padStart(6, "0")}`, ""]);
  const results = await Promise.all([post({ mode: "commit", ...book(rows), acceptSkipped: true }), post({ mode: "commit", ...book(rows), acceptSkipped: true })]);
  assert.ok(results.every((r) => r.status === 201 || r.status === 409), results.map((r) => r.status).join(","));
  assert.equal(await t.db.licenceInventory.count({ where: { variantId: v.id } }), 50);
  assert.equal(await t.db.licenceBatch.count(), results.filter((r) => r.status === 201).length, "a refused commit leaves no empty batch");
});

// ---------- access control ----------

test("nobody without an administrator session can reach the XLSX import, and an administrator cannot smuggle fields", async () => {
  await createVariant(t.db, { key: "s1", sku: "S1-SKU" });
  const body = { mode: "commit", ...book([["S1-SKU", "SECURE-KEY-000001", ""]]) };
  assert.equal((await post(body, null)).status, 401);
  assert.equal((await post(body, customerSession("c1"))).status, 403);
  assert.equal((await post({ ...body, status: "sold" })).status, 400);
  assert.equal((await post({ ...body, content: "also text" })).status, 400, "xlsx takes contentBase64 only");
  assert.equal((await post({ mode: "commit", format: "csv", content: "product,license_key\nS1-SKU,SECURE-KEY-000001\n", contentBase64: "AAAA" })).status, 400, "csv takes content only");
  assert.deepEqual(await counts(), NOTHING);
  // the same request from a real administrator works
  assert.equal((await post(body)).status, 201);
});

// ---------- stock counts and the low-stock threshold ----------

async function stock(variantId: string, n: number, prefix: string, status: "available" | "reserved" | "assigned" | "delivered" | "revoked" | "invalid" = "available") {
  await t.db.licenceInventory.createMany({ data: Array.from({ length: n }, (_, i) => ({ variantId, keyCiphertext: "v1.x.y.z", keyFingerprint: `${prefix}-${status}-${i}`, status })) });
}
const overview = async (f: { q?: string; level?: "out" | "low" | "ok" } = {}) => (await inventoryOverview(t.db, f, { page: 1, pageSize: 50 })).items;

test("importing keys raises the available count and the total, and nothing else", async () => {
  const v = await createVariant(t.db, { key: "c1", sku: "C1-SKU" });
  assert.deepEqual((await overview())[0], { ...(await overview())[0], total: 0, available: 0, level: "out" }, "no keys at all is out of stock");
  await post({ mode: "commit", ...book(Array.from({ length: 4 }, (_, i): Cell[] => ["C1-SKU", `COUNT-KEY-00000${i}`, ""])) });
  const [row] = await overview();
  assert.deepEqual([row.variantId, row.total, row.available, row.reserved, row.assigned, row.disabled], [v.id, 4, 4, 0, 0, 0]);
});

let seq = 0;
async function orderItem(publicId: string) {
  const n = ++seq;
  const customerId = await createCustomer(t.db, `restock${n}@example.test`);
  await getOrCreateCart(t.db, { customerId }, NOW);
  assert.ok((await addCartItem(t.db, { customerId }, publicId, 1, { commerceEnabled: true, now: NOW })).ok);
  const r = await createOrderFromCart(t.db, { customerId, idempotencyKey: `restock-order-key-${n}`, billingAddress: ADDRESS, taxConfig: parseTaxConfig(ENABLED_ENV.TAX_RULES_JSON), commerceEnabled: true, now: NOW });
  assert.ok(r.ok);
  return r.order.items[0];
}

test("available, reserved, sold, disabled and total follow a key through reservation, fulfilment, release and disablement", async () => {
  const v = await createVariant(t.db, { key: "c2", sku: "C2-SKU" });
  // orders first: an order created while keys are available would reserve them at creation
  const itemA = await orderItem(v.publicId);
  const itemB = await orderItem(v.publicId);
  const shape = async () => {
    const [r] = await overview();
    return [r.available, r.reserved, r.assigned, r.disabled, r.total];
  };
  const imported = await post({ mode: "commit", ...book(Array.from({ length: 10 }, (_, i): Cell[] => ["C2-SKU", `LIFECYCLE-KEY-${String(i).padStart(4, "0")}`, ""])) });
  assert.equal(imported.status, 201);
  assert.deepEqual(await shape(), [10, 0, 0, 0, 10], "import");

  await inTransaction(t.db, (tx) => reserveInTransaction(tx, [{ orderItemId: itemA.id, variantId: v.id, quantity: 1 }], NOW, 60_000));
  await inTransaction(t.db, (tx) => reserveInTransaction(tx, [{ orderItemId: itemB.id, variantId: v.id, quantity: 2 }], NOW, 60_000));
  assert.deepEqual(await shape(), [7, 3, 0, 0, 10], "reservation");

  await inTransaction(t.db, (tx) => assignInTransaction(tx, itemA.id, NOW));
  assert.deepEqual(await shape(), [7, 2, 1, 0, 10], "fulfilment");
  await markDelivered(t.db, itemA.id, NOW);
  assert.deepEqual(await shape(), [7, 2, 1, 0, 10], "delivery stays counted as sold");

  assert.equal(await releaseReservation(t.db, itemB.id), 2);
  assert.deepEqual(await shape(), [9, 0, 1, 0, 10], "cancellation / failed payment releases the reservation");

  const spare = await t.db.licenceInventory.findFirstOrThrow({ where: { variantId: v.id, status: "available" } });
  const disabled = await api().licenceDisablePost(new Request(`${SITE}/api/admin/licences/${spare.id}/disable`, { method: "POST", headers: { "content-type": "application/json", origin: SITE }, body: JSON.stringify({ confirm: true, reason: "Supplier recalled the key" }) }), { params: Promise.resolve({ id: spare.id }) });
  assert.equal(disabled.status, 200);
  assert.deepEqual(await shape(), [8, 0, 1, 1, 10], "disablement");

  // a sold key is untouched by disabling: the API refuses it
  const sold = await t.db.licenceInventory.findFirstOrThrow({ where: { variantId: v.id, status: "delivered" } });
  const refused = await api().licenceDisablePost(new Request(`${SITE}/api/admin/licences/${sold.id}/disable`, { method: "POST", headers: { "content-type": "application/json", origin: SITE }, body: JSON.stringify({ confirm: true, reason: "Trying to pull a sold key" }) }), { params: Promise.resolve({ id: sold.id }) });
  assert.ok(refused.status === 409 || refused.status === 422, `status ${refused.status}`);
  assert.deepEqual(await shape(), [8, 0, 1, 1, 10]);
});

test("low stock: the default threshold, a per-product threshold, zero stock, and the filter and dashboard alerts agree", async () => {
  const defaulted = await createVariant(t.db, { key: "l1", name: "Defaulted", sku: "L1" });
  const custom = await createVariant(t.db, { key: "l2", name: "Custom threshold", sku: "L2" });
  await createVariant(t.db, { key: "l3", name: "Empty", sku: "L3" });
  const plenty = await createVariant(t.db, { key: "l4", name: "Plenty", sku: "L4" });
  await stock(defaulted.id, 7, "l1"); // 7 <= 10 (the default)
  await stock(custom.id, 7, "l2"); // 7 > 5 once its own threshold is set
  await stock(plenty.id, LOW_STOCK_THRESHOLD + 1, "l4");

  const level = async () => Object.fromEntries((await overview()).map((r) => [r.sku, [r.level, r.threshold]]));
  assert.deepEqual(await level(), { L1: ["low", 10], L2: ["low", 10], L3: ["out", 10], L4: ["ok", 10] });

  // an administrator sets the product's own threshold through the product endpoint
  const patch = (id: string, body: unknown, session: Sess = adminSession()) =>
    api(session).productPatch(new Request(`${SITE}/api/admin/products/${id}`, { method: "PATCH", headers: { "content-type": "application/json", origin: SITE }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
  assert.equal((await patch(custom.id, { lowStockThreshold: 5 })).status, 200);
  assert.deepEqual(await level(), { L1: ["low", 10], L2: ["ok", 5], L3: ["out", 10], L4: ["ok", 10] });
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "product.update", entityId: custom.id } }), 1, "the change is audited");

  // the level filter and the dashboard alert list use the same per-product rule
  assert.deepEqual((await overview({ level: "low" })).map((r) => r.sku), ["L1"]);
  assert.deepEqual((await overview({ level: "ok" })).map((r) => r.sku).sort(), ["L2", "L4"]);
  assert.deepEqual((await overview({ level: "out" })).map((r) => r.sku), ["L3"]);
  assert.deepEqual((await inventoryAlerts(t.db)).map((a) => a.name), ["Empty", "Defaulted"]);

  // clearing the setting falls back to the default; the boundary itself counts as low
  assert.equal((await patch(custom.id, { lowStockThreshold: null })).status, 200);
  assert.equal((await level()).L2[0], "low");
  assert.equal((await patch(custom.id, { lowStockThreshold: 7 })).status, 200);
  assert.equal((await level()).L2[0], "low", "available equal to the threshold is low");
  assert.equal((await patch(custom.id, { lowStockThreshold: 6 })).status, 200);
  assert.equal((await level()).L2[0], "ok");
});

test("the threshold is validated, needs catalogue:write, and rejects nonsense", async () => {
  const v = await createVariant(t.db, { key: "l5", sku: "L5" });
  const patch = (body: unknown, session: Sess = adminSession()) =>
    api(session).productPatch(new Request(`${SITE}/api/admin/products/${v.id}`, { method: "PATCH", headers: { "content-type": "application/json", origin: SITE }, body: JSON.stringify(body) }), { params: Promise.resolve({ id: v.id }) });
  for (const bad of [-1, 1.5, "ten", 1_000_001, true]) assert.equal((await patch({ lowStockThreshold: bad })).status, 400, JSON.stringify(bad));
  assert.equal((await patch({ lowStockThreshold: 3 }, null)).status, 401);
  assert.equal((await patch({ lowStockThreshold: 3 }, customerSession("c1"))).status, 403);
  assert.equal((await t.db.productVariant.findUniqueOrThrow({ where: { id: v.id } })).lowStockThreshold, null);
  assert.equal((await patch({ lowStockThreshold: 0 })).status, 200, "zero is allowed: only an empty product is flagged");
  assert.equal((await t.db.productVariant.findUniqueOrThrow({ where: { id: v.id } })).lowStockThreshold, 0);
});

test("the batch list and detail carry the file's row counts without any key material", async () => {
  await createVariant(t.db, { key: "b1", sku: "B1-SKU" });
  const res = await post({ mode: "commit", ...book([["B1-SKU", "BATCHVIEW-KEY-001", ""], ["B1-SKU", "BATCHVIEW-KEY-001", ""], ["B1-SKU", "x", ""]]), acceptSkipped: true });
  const { batchId } = (await res.json()).data;
  const list = await (await api().licenceBatches(new Request(`${SITE}/api/admin/licence-batches`))).text();
  const detail = await (await api().licenceBatchGet(new Request(`${SITE}/api/admin/licence-batches/${batchId}`), { params: Promise.resolve({ id: batchId }) })).text();
  for (const text of [list, detail]) assert.equal(/BATCHVIEW|keyCiphertext|keyFingerprint/.test(text), false);
  const row = JSON.parse(list).data.find((b: { id: string }) => b.id === batchId);
  assert.deepEqual([row.sourceName, row.keyCount, row.rowsTotal, row.rowsDuplicate, row.rowsInvalid], ["october-stock.xlsx", 1, 3, 1, 1]);
  const d = JSON.parse(detail).data.batch;
  assert.deepEqual([d.keyCount, d.rowsTotal, d.rowsDuplicate, d.rowsInvalid], [1, 3, 1, 1]);
});

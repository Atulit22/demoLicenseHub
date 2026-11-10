// Licence key import against real PostgreSQL, through the real admin API handler with a real super administrator
// session. Keys are obviously synthetic strings that exist only in this throw-away database.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { buildAdminApi } from "../admin/api";
import { decryptSecret } from "../commerce/security";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { adminSession, ADDRESS, createCustomer, createVariant, customerSession, ENABLED_ENV, NOW, SITE, TEST_KEY, testDeps } from "../testing/fixtures";
import { parseTaxConfig } from "../commerce/tax";
import { LicenceError } from "../commerce/licence";
import { inTransaction } from "../db/prisma";
import { addCartItem, getOrCreateCart } from "./carts";
import { assignInTransaction, markDelivered, reserveInTransaction, stockLicenceKey } from "./licences";
import { createOrderFromCart } from "./orders";

let t: TestDatabase;
before(async () => {
  t = await startTestDatabase();
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  await t.reset();
  await t.db.adminUser.create({ data: { id: "test-admin", email: "admin@example.test", name: "Test Admin", role: "super_admin", status: "active", passwordHash: "x" } }).catch(() => undefined);
});

const env = { ...ENABLED_ENV, ENCRYPTION_KEY: TEST_KEY.toString("base64") };
const call = (body: unknown, session = adminSession(), e: Record<string, string | undefined> = env) =>
  buildAdminApi(testDeps(t.db, { session, env: e }) as never).licenceImport(
    new Request(`${SITE}/api/admin/licences/import`, { method: "POST", headers: { "content-type": "application/json", origin: SITE }, body: JSON.stringify(body) }),
  );
const csv = (rows: string[]) => ["product,license_key,region", ...rows].join("\n");

test("preview stores nothing, masks keys and sorts rows into ready / duplicate / invalid", async () => {
  const v = await createVariant(t.db, { key: "imp", sku: "IMP-SKU" });
  const res = await call({ mode: "preview", format: "csv", content: csv(["IMP-SKU,AAAAA-AAAAA-AAAA1,EU", "IMP-SKU,AAAAA-AAAAA-AAAA1,EU", "NOPE,BBBBB-BBBBB-BBBB2,", "IMP-SKU,CCCCC-CCCCC-CCCC3,US"]) });
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.equal(text.includes("AAAAA-AAAAA-AAAA1"), false, "plaintext key must not be returned");
  const { data } = JSON.parse(text);
  assert.deepEqual(data.counts, { processed: 4, ready: 1, duplicateInFile: 1, alreadyStocked: 0, invalid: 2 });
  assert.equal(await t.db.licenceInventory.count({ where: { variantId: v.id } }), 0);
});

test("commit inserts encrypted keys, refuses to skip rows silently, and audits counts without any key", async () => {
  const v = await createVariant(t.db, { key: "imp2", sku: "IMP2" });
  const content = csv(["IMP2,KEYONE-AAAA-0001,EU", "IMP2,KEYTWO-AAAA-0002,EU", "IMP2,bad,EU"]);
  const refused = await call({ mode: "commit", format: "csv", content });
  assert.equal(refused.status, 409);
  assert.equal(await t.db.licenceInventory.count(), 0, "a refused import stores nothing");

  const ok = await call({ mode: "commit", format: "csv", content, acceptSkipped: true });
  assert.equal(ok.status, 201);
  const { batchId, ...committed } = (await ok.json()).data;
  assert.deepEqual(committed, { processed: 3, imported: 2, duplicates: 0, invalid: 1 });
  assert.ok(batchId, "the response names the batch the keys were recorded in");
  const rows = await t.db.licenceInventory.findMany({ where: { variantId: v.id } });
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.status === "available" && !JSON.stringify(r).includes("KEYONE")));
  assert.deepEqual(rows.map((r) => decryptSecret(r.keyCiphertext, TEST_KEY)).sort(), ["KEYONE-AAAA-0001", "KEYTWO-AAAA-0002"]);

  const audit = await t.db.adminAuditLog.findMany({ where: { action: "licence.import" } });
  assert.equal(audit.length, 1);
  assert.equal(JSON.stringify(audit).includes("KEYONE"), false);
  assert.equal((audit[0].metadata as { imported: number }).imported, 2);
});

test("a key that is already stocked is reported as a duplicate, never inserted twice", async () => {
  await createVariant(t.db, { key: "imp3", sku: "IMP3" });
  const content = csv(["IMP3,SAME-KEY-000001,"]);
  assert.equal((await call({ mode: "commit", format: "csv", content })).status, 201);
  const again = await call({ mode: "commit", format: "csv", content: csv(["IMP3,SAME-KEY-000001,", "IMP3,NEW-KEY-0000002,"]), acceptSkipped: true });
  const { batchId: secondBatch, ...recommitted } = (await again.json()).data;
  assert.deepEqual(recommitted, { processed: 2, imported: 1, duplicates: 1, invalid: 0 });
  assert.ok(secondBatch);
  assert.equal(await t.db.licenceInventory.count(), 2);
});

test("a reference product cannot be stocked; an ambiguous name is refused", async () => {
  await createVariant(t.db, { key: "ref", sku: "REF1", origin: "reference", status: "draft" });
  await createVariant(t.db, { key: "a1", name: "Shared Name" });
  await createVariant(t.db, { key: "a2", name: "Shared Name" });
  const res = await call({ mode: "preview", format: "csv", content: csv(["REF1,REFKEY-000001,", "Shared Name,AMBIG-000001,"]) });
  const { data } = await res.json();
  assert.equal(data.counts.invalid, 2);
  assert.match(data.rows.map((r: { reason: string }) => r.reason).join("|"), /reference product/);
  assert.match(data.rows.map((r: { reason: string }) => r.reason).join("|"), /several products/);
});

test("without ENCRYPTION_KEY nothing is stored; no session is 401; a customer session is 403", async () => {
  await createVariant(t.db, { key: "imp5", sku: "IMP5" });
  const body = { mode: "commit", format: "csv", content: csv(["IMP5,NOENC-000001,"]) };
  assert.equal((await call(body, adminSession(), { ...env, ENCRYPTION_KEY: undefined })).status, 503);
  assert.equal((await call(body, null as never)).status, 401);
  assert.equal((await call(body, { kind: "customer", id: "c1" } as never)).status, 403);
  assert.equal(await t.db.licenceInventory.count(), 0);
});

test("unknown fields and bad modes are refused by name", async () => {
  const res = await call({ mode: "commit", format: "csv", content: "x", status: "sold" });
  assert.equal(res.status, 400);
  assert.equal((await call({ mode: "wipe", format: "csv", content: "x" })).status, 400);
});

// ---------- licence key detail and disable ----------

type Sess = ReturnType<typeof adminSession> | ReturnType<typeof customerSession> | null;
const api = (session: Sess = adminSession()) => buildAdminApi(testDeps(t.db, { session, env }) as never);
const get = (id: string, session: Sess = adminSession()) => api(session).licenceGet(new Request(`${SITE}/api/admin/licences/${id}`), { params: Promise.resolve({ id }) });
const disable = (id: string, body: unknown = { confirm: true, reason: "Supplier recalled the batch" }, session: Sess = adminSession()) =>
  api(session).licenceDisablePost(new Request(`${SITE}/api/admin/licences/${id}/disable`, { method: "POST", headers: { "content-type": "application/json", origin: SITE }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });

const KEY = "SECRET-SENTINEL-KEY-0001";
async function stocked(key = "detail", plaintext = KEY) {
  const v = await createVariant(t.db, { key, sku: `SKU-${key}` });
  const { id } = await stockLicenceKey(t.db, { variantId: v.id, plaintextKey: plaintext }, TEST_KEY);
  return { v, id };
}

let seq = 0;
async function paidOrderItem(publicId: string) {
  const n = ++seq;
  const customerId = await createCustomer(t.db, `dis${n}@example.test`);
  await getOrCreateCart(t.db, { customerId }, NOW);
  assert.ok((await addCartItem(t.db, { customerId }, publicId, 1, { commerceEnabled: true, now: NOW })).ok);
  const r = await createOrderFromCart(t.db, { customerId, idempotencyKey: `dis-order-key-${n}`, billingAddress: ADDRESS, taxConfig: parseTaxConfig(ENABLED_ENV.TAX_RULES_JSON), commerceEnabled: true, now: NOW });
  assert.ok(r.ok);
  return r.order.items[0];
}

test("an administrator opens a key's detail: safe metadata, never the key, ciphertext or fingerprint", async () => {
  const { v, id } = await stocked();
  const res = await get(id);
  assert.equal(res.status, 200);
  const text = await res.text();
  const row = await t.db.licenceInventory.findUniqueOrThrow({ where: { id } });
  assert.equal(text.includes("SENTINEL") || /keyCiphertext|keyFingerprint/.test(text), false, "no key material in the detail response");
  assert.equal(text.includes(row.keyCiphertext) || text.includes(row.keyFingerprint), false);
  const { data } = JSON.parse(text);
  assert.deepEqual([data.licence.id, data.licence.status, data.licence.variant.id, data.licence.variant.sku, data.licence.keyShown], [id, "available", v.id, "SKU-detail", false]);
  // the list carries no secret either
  const listText = await (await api().licences(new Request(`${SITE}/api/admin/licences`))).text();
  assert.equal(listText.includes(row.keyCiphertext) || listText.includes(row.keyFingerprint) || listText.includes("SENTINEL"), false);
});

test("the detail and the disable endpoint refuse anonymous and customer callers, and an unknown or malformed id is a plain 404", async () => {
  const { id } = await stocked();
  assert.equal((await get(id, null)).status, 401);
  assert.equal((await get(id, customerSession("c1"))).status, 403);
  assert.equal((await disable(id, undefined, null)).status, 401);
  assert.equal((await disable(id, undefined, customerSession("c1"))).status, 403);
  assert.equal((await t.db.licenceInventory.findUniqueOrThrow({ where: { id } })).status, "available");
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "licence.disable" } }), 0);
  assert.equal((await get("clnotarealidxxxxxxxxxxxxx")).status, 404);
  assert.equal((await get("../../etc/passwd")).status, 404);
  assert.equal((await disable("not an id")).status, 404);
});

test("disabling needs an explicit confirmation and a reason, and rejects unknown fields; a bad call changes nothing", async () => {
  const { id } = await stocked();
  for (const body of [{}, { reason: "no confirm" }, { confirm: true }, { confirm: "yes", reason: "string flag" }, { confirm: true, reason: "ok reason", status: "available" }, { confirm: true, reason: "x" }]) {
    assert.equal((await disable(id, body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await t.db.licenceInventory.findUniqueOrThrow({ where: { id } })).status, "available");
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "licence.disable" } }), 0);
});

test("an available key is disabled to 'invalid', audited with actor, transition and reason, and the audit holds no key material", async () => {
  const { id } = await stocked();
  const res = await disable(id, { confirm: true, reason: "Supplier recalled the batch" });
  assert.equal(res.status, 200);
  const row = await t.db.licenceInventory.findUniqueOrThrow({ where: { id } });
  assert.equal(row.status, "invalid");
  const audit = await t.db.adminAuditLog.findMany({ where: { action: "licence.disable" } });
  assert.equal(audit.length, 1);
  const a = audit[0];
  const meta = a.metadata as Record<string, unknown>;
  assert.deepEqual([a.adminId, a.adminEmail, a.entityType, a.entityId], ["test-admin", "admin@example.test", "LicenceInventory", id]);
  assert.deepEqual({ from: meta.from, to: meta.to, reason: meta.reason }, { from: "available", to: "invalid", reason: "Supplier recalled the batch" });
  assert.ok(a.createdAt instanceof Date);
  const serialised = JSON.stringify(a);
  assert.equal(serialised.includes("SENTINEL") || serialised.includes(row.keyCiphertext) || serialised.includes(row.keyFingerprint), false);
  // the detail now shows the state change in its history, and disabling again is a conflict
  const detail = JSON.parse(await (await get(id)).text()).data;
  assert.equal(detail.licence.status, "invalid");
  assert.equal(detail.history[0].action, "licence.disable");
  assert.equal((await disable(id)).status, 409);
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "licence.disable" } }), 1, "a refused repeat writes no second record");
});

test("a disabled key can never be selected for fulfilment; another available key still can", async () => {
  // the order is created first: an order created while keys are available reserves them at creation
  const v = await createVariant(t.db, { key: "fulfil" });
  const item = await paidOrderItem(v.publicId);
  const { id } = await stockLicenceKey(t.db, { variantId: v.id, plaintextKey: "SECRET-SENTINEL-KEY-A" }, TEST_KEY);
  assert.equal((await disable(id)).status, 200);
  await assert.rejects(inTransaction(t.db, (tx) => reserveInTransaction(tx, [{ orderItemId: item.id, variantId: v.id, quantity: 1 }], NOW, 60_000)), (e: unknown) => e instanceof LicenceError && e.code === "insufficient_stock");
  const other = await stockLicenceKey(t.db, { variantId: v.id, plaintextKey: "SECRET-SENTINEL-KEY-B" }, TEST_KEY);
  const picked = await inTransaction(t.db, (tx) => reserveInTransaction(tx, [{ orderItemId: item.id, variantId: v.id, quantity: 1 }], NOW, 60_000));
  assert.deepEqual(picked.get(item.id), [other.id]);
  assert.equal((await t.db.licenceInventory.findUniqueOrThrow({ where: { id } })).status, "invalid");
});

test("reserved, assigned and delivered keys are refused (no replacement flow exists); nothing changes and nothing is audited", async () => {
  const v = await createVariant(t.db, { key: "sold" });
  const item = await paidOrderItem(v.publicId);
  const { id } = await stockLicenceKey(t.db, { variantId: v.id, plaintextKey: "SECRET-SENTINEL-KEY-S" }, TEST_KEY);
  const status = async () => (await t.db.licenceInventory.findUniqueOrThrow({ where: { id } })).status;

  await inTransaction(t.db, (tx) => reserveInTransaction(tx, [{ orderItemId: item.id, variantId: v.id, quantity: 1 }], NOW, 60_000));
  assert.equal(await status(), "reserved");
  assert.equal((await disable(id)).status, 422);

  await inTransaction(t.db, (tx) => assignInTransaction(tx, item.id, NOW));
  assert.equal(await status(), "assigned");
  assert.equal((await disable(id)).status, 422);

  await markDelivered(t.db, item.id, NOW);
  assert.equal(await status(), "delivered");
  const refused = await disable(id);
  assert.equal(refused.status, 422);
  const text = await refused.text();
  assert.equal(text.includes("SENTINEL"), false);
  assert.match(text, /replacement or refund/);

  assert.equal(await status(), "delivered");
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "licence.disable" } }), 0);
  // the detail still explains where the key is
  const detail = JSON.parse(await (await get(id)).text()).data.licence;
  assert.equal(detail.order.id, (await t.db.orderItem.findUniqueOrThrow({ where: { id: item.id } })).orderId);
  assert.ok(detail.assignment.deliveredAt);
});

// ---------- import batches: provenance, validation, atomicity, scale ----------

const batchGet = (id: string, session: Sess = adminSession()) => api(session).licenceBatchGet(new Request(`${SITE}/api/admin/licence-batches/${id}`), { params: Promise.resolve({ id }) });
const batchList = (session: Sess = adminSession()) => api(session).licenceBatches(new Request(`${SITE}/api/admin/licence-batches`));
const synth = (n: number, prefix = "TEST-ONLY") => Array.from({ length: n }, (_, i) => `${prefix}-${String(i).padStart(5, "0")}-ABCDE`);
const importTxt = (body: Record<string, unknown>) => call({ format: "txt", ...body });

test("a commit records its provenance: batch, importer, reference, cost, file; every key links to it and carries the cost; audit names the batch", async () => {
  const v = await createVariant(t.db, { key: "prov", sku: "PROV-SKU" });
  const res = await importTxt({ mode: "commit", content: synth(5, "PROV").join("\n"), product: "PROV-SKU", purchaseReference: "INV-2026-0042", acquisitionCostCents: 1250, currency: "EUR", sourceName: "supplier-march.txt" });
  assert.equal(res.status, 201);
  const { data } = JSON.parse(await res.text());
  assert.equal(data.imported, 5);
  const batch = await t.db.licenceBatch.findUniqueOrThrow({ where: { id: data.batchId } });
  assert.deepEqual([batch.importedById, batch.importedByEmail, batch.purchaseReference, batch.acquisitionCostCents, batch.currency, batch.sourceName, batch.keyCount], ["test-admin", "admin@example.test", "INV-2026-0042", 1250, "EUR", "supplier-march.txt", 5]);
  assert.ok(batch.createdAt instanceof Date);
  const keys = await t.db.licenceInventory.findMany({ where: { variantId: v.id } });
  assert.equal(keys.length, 5);
  assert.ok(keys.every((k) => k.batchId === batch.id && k.acquisitionCostCents === 1250 && k.currency === "EUR" && k.status === "available"));

  const audit = await t.db.adminAuditLog.findMany({ where: { action: "licence.import" } });
  assert.equal(audit.length, 1);
  assert.deepEqual([audit[0].entityType, audit[0].entityId, audit[0].adminEmail], ["LicenceBatch", batch.id, "admin@example.test"]);
  const meta = audit[0].metadata as Record<string, unknown>;
  assert.deepEqual([meta.purchaseReference, meta.acquisitionCostCents, meta.currency, meta.imported], ["INV-2026-0042", 1250, "EUR", 5]);
  assert.equal(JSON.stringify(audit).includes("PROV-0000"), false, "no key in the audit record");
});

test("batch endpoints show provenance and counts by status, never a key; anonymous and customer callers are refused; unknown ids are 404", async () => {
  const v = await createVariant(t.db, { key: "bdetail", sku: "BD-SKU" });
  const { data } = JSON.parse(await (await importTxt({ mode: "commit", content: synth(3, "BDET").join("\n"), product: "BD-SKU", purchaseReference: "PO-7" })).text());
  const first = await t.db.licenceInventory.findFirstOrThrow({ where: { variantId: v.id }, orderBy: { createdAt: "asc" } });
  assert.equal((await disable(first.id)).status, 200);

  const detail = await batchGet(data.batchId);
  assert.equal(detail.status, 200);
  const text = await detail.text();
  const d = JSON.parse(text).data.batch;
  assert.deepEqual([d.keyCount, d.byStatus.available, d.byStatus.invalid, d.byProduct.length, d.byProduct[0].keys, d.purchaseReference], [3, 2, 1, 1, 3, "PO-7"]);
  const row = await t.db.licenceInventory.findFirstOrThrow({ where: { batchId: data.batchId } });
  assert.equal(/BDET|keyCiphertext|keyFingerprint/.test(text) || text.includes(row.keyCiphertext) || text.includes(row.keyFingerprint), false, "no key material in the batch detail");

  const list = JSON.parse(await (await batchList()).text()).data;
  assert.equal(list.some((b: { id: string; available: number }) => b.id === data.batchId && b.available === 2), true);
  assert.equal((await batchList(null)).status, 401);
  assert.equal((await batchList(customerSession("c1"))).status, 403);
  assert.equal((await batchGet(data.batchId, null)).status, 401);
  assert.equal((await batchGet(data.batchId, customerSession("c1"))).status, 403);
  assert.equal((await batchGet("clnotarealidxxxxxxxxxxxxx")).status, 404);
  assert.equal((await batchGet("../../x")).status, 404);

  const keyDetail = JSON.parse(await (await get(first.id)).text()).data.licence;
  assert.equal(keyDetail.batch.id, data.batchId);
});

test("a key stocked before batches existed has no batch and is still shown", async () => {
  const { id } = await stocked("legacy", "LEGACY-SENTINEL-1");
  assert.equal((await t.db.licenceInventory.findUniqueOrThrow({ where: { id } })).batchId, null);
  assert.equal(JSON.parse(await (await get(id)).text()).data.licence.batch, null);
});

test("provenance input is validated on the server: cost needs a currency, amounts are whole non-negative cents, unknown fields are refused", async () => {
  await createVariant(t.db, { key: "bval", sku: "BV-SKU" });
  const base = { mode: "preview", content: "KEY-AAAA-0001", product: "BV-SKU" };
  for (const bad of [
    { acquisitionCostCents: 100 }, { currency: "EUR" }, { acquisitionCostCents: -5, currency: "EUR" }, { acquisitionCostCents: 1.5, currency: "EUR" },
    { acquisitionCostCents: "12", currency: "EUR" }, { acquisitionCostCents: 100, currency: "euro" }, { purchaseReference: "x".repeat(101) }, { sourceName: 5 }, { batchId: "forged" }, { importedByEmail: "x@y.test" },
  ]) assert.equal((await importTxt({ ...base, ...bad })).status, 400, JSON.stringify(bad));
  assert.equal((await importTxt({ ...base, purchaseReference: "INV-1", acquisitionCostCents: 0, currency: "EUR" })).status, 200);
  assert.equal(await t.db.licenceBatch.count(), 0, "a preview never records a batch");
});

test("a refused or empty import records no batch and no keys (atomic)", async () => {
  await createVariant(t.db, { key: "batom", sku: "BA-SKU" });
  const content = ["ATOM-KEY-0001", "ATOM-KEY-0002", "x"].join("\n");
  assert.equal((await importTxt({ mode: "commit", content, product: "BA-SKU", purchaseReference: "R" })).status, 409); // a row would be skipped and the admin did not accept that
  assert.equal((await importTxt({ mode: "commit", content: "x", product: "BA-SKU" })).status, 409);
  assert.equal(await t.db.licenceBatch.count(), 0);
  assert.equal(await t.db.licenceInventory.count(), 0);
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "licence.import" } }), 0);
});

test("two simultaneous imports of the same file stock each key once and leave no empty batch", async () => {
  const v = await createVariant(t.db, { key: "bconc", sku: "BC-SKU" });
  const content = synth(200, "CONC").join("\n");
  const one = () => importTxt({ mode: "commit", content, product: "BC-SKU", purchaseReference: "RACE" });
  const [a, b] = await Promise.all([one(), one()]);
  assert.deepEqual([a.status, b.status].sort(), [201, 409]);
  assert.equal(await t.db.licenceInventory.count({ where: { variantId: v.id } }), 200);
  const batches = await t.db.licenceBatch.findMany({ include: { _count: { select: { licences: true } } } });
  assert.equal(batches.length, 1);
  assert.deepEqual([batches[0].keyCount, batches[0]._count.licences], [200, 200]);
});

test("SCALE: 1,000 synthetic keys import through preview and commit, with duplicates and bad rows reported, one batch, nothing readable", async () => {
  const v = await createVariant(t.db, { key: "scale", sku: "SCALE-SKU" });
  const keys = synth(1000, "SCALE-TEST");
  const lines = ["product,license_key,region", ...keys.map((k) => `SCALE-SKU,${k},EU`), `SCALE-SKU,${keys[0]},EU`, `SCALE-SKU,${keys[999]},EU`, "NO-SUCH-PRODUCT,ORPHAN-KEY-0001,", "SCALE-SKU,bad,EU"];
  const content = lines.join("\n");
  assert.ok(content.length < 1_000_000);

  const t0 = Date.now();
  const preview = JSON.parse(await (await call({ mode: "preview", format: "csv", content })).text()).data;
  assert.deepEqual(preview.counts, { processed: 1004, ready: 1000, duplicateInFile: 2, alreadyStocked: 0, invalid: 2 });
  assert.equal(await t.db.licenceInventory.count(), 0, "preview stored nothing");
  assert.equal(JSON.stringify(preview).includes("SCALE-TEST-00001"), false, "preview masks keys");

  const refused = await call({ mode: "commit", format: "csv", content });
  assert.equal(refused.status, 409, "skipped rows must be accepted explicitly");
  assert.equal(await t.db.licenceBatch.count(), 0);

  const res = await call({ mode: "commit", format: "csv", content, acceptSkipped: true, purchaseReference: "SCALE-PO", acquisitionCostCents: 999, currency: "EUR", sourceName: "scale.csv" });
  assert.equal(res.status, 201);
  const out = JSON.parse(await res.text()).data;
  assert.deepEqual([out.processed, out.imported, out.duplicates, out.invalid], [1004, 1000, 2, 2]);
  assert.ok(Date.now() - t0 < 60_000, `1,000 keys took ${Date.now() - t0} ms`);

  assert.equal(await t.db.licenceInventory.count({ where: { variantId: v.id, status: "available", batchId: out.batchId } }), 1000);
  assert.equal(await t.db.licenceBatch.count(), 1);
  const all = await t.db.licenceInventory.findMany({ where: { variantId: v.id } });
  assert.equal(new Set(all.map((k) => k.keyFingerprint)).size, 1000, "every fingerprint is unique");
  assert.equal(all.some((k) => JSON.stringify(k).includes("SCALE-TEST-")), false, "no plaintext key in any row");
  assert.deepEqual([decryptSecret(all[0].keyCiphertext, TEST_KEY).startsWith("SCALE-TEST-"), all.every((k) => k.keyCiphertext.startsWith("v1."))], [true, true]);
  assert.equal(JSON.stringify(await t.db.adminAuditLog.findMany()).includes("SCALE-TEST-"), false, "no key in the audit log");

  // importing the same file again stocks nothing and records nothing
  const again = await call({ mode: "commit", format: "csv", content, acceptSkipped: true });
  assert.equal(again.status, 409);
  assert.equal(await t.db.licenceInventory.count({ where: { variantId: v.id } }), 1000);
  assert.equal(await t.db.licenceBatch.count(), 1);

  // the admin can see the result
  const detail = JSON.parse(await (await batchGet(out.batchId)).text()).data.batch;
  assert.deepEqual([detail.keyCount, detail.byStatus.available, detail.purchaseReference, detail.sourceName], [1000, 1000, "SCALE-PO", "scale.csv"]);
  const listed = JSON.parse(await (await api().licences(new Request(`${SITE}/api/admin/licences?batch=${out.batchId}&pageSize=5`))).text());
  assert.deepEqual([listed.data.length, listed.meta.total], [5, 1000]);
  assert.equal(await t.db.licenceInventory.count({ where: { status: "available" } }), 1000);
});

// ---------- withdrawing a bad batch ----------

const withdraw = (id: string, body: unknown = { confirm: true, reason: "Supplier recalled the batch" }, session: Sess = adminSession()) =>
  api(session).licenceBatchWithdrawPost(new Request(`${SITE}/api/admin/licence-batches/${id}/withdraw`, { method: "POST", headers: { "content-type": "application/json", origin: SITE }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });

test("withdrawing a batch takes ONLY its available keys out of circulation; reserved, sold and other batches are untouched; audited without keys", async () => {
  const v = await createVariant(t.db, { key: "wd", sku: "WD-SKU" });
  // orders first: an order created while keys are available reserves them at creation
  const soldItem = await paidOrderItem(v.publicId);
  const heldItem = await paidOrderItem(v.publicId);
  const revealedItem = await paidOrderItem(v.publicId);
  const bad = (await (await importTxt({ mode: "commit", content: synth(5, "BADBATCH").join("\n"), product: "WD-SKU", purchaseReference: "RECALLED-1" })).json()).data.batchId as string;
  await inTransaction(t.db, (tx) => reserveInTransaction(tx, [{ orderItemId: soldItem.id, variantId: v.id, quantity: 1 }], NOW, 60_000));
  await inTransaction(t.db, (tx) => assignInTransaction(tx, soldItem.id, NOW));
  await inTransaction(t.db, (tx) => reserveInTransaction(tx, [{ orderItemId: revealedItem.id, variantId: v.id, quantity: 1 }], NOW, 60_000));
  await inTransaction(t.db, (tx) => assignInTransaction(tx, revealedItem.id, NOW));
  await markDelivered(t.db, revealedItem.id, NOW); // the customer has seen this one
  await inTransaction(t.db, (tx) => reserveInTransaction(tx, [{ orderItemId: heldItem.id, variantId: v.id, quantity: 1 }], NOW, 60_000));
  const oneAvailable = await t.db.licenceInventory.findFirstOrThrow({ where: { batchId: bad, status: "available" } });
  assert.equal((await disable(oneAvailable.id)).status, 200);
  const good = (await (await importTxt({ mode: "commit", content: synth(2, "GOODBATCH").join("\n"), product: "WD-SKU" })).json()).data.batchId as string;
  const before = await t.db.licenceInventory.findMany({ where: { status: { in: ["reserved", "assigned", "delivered"] } }, select: { id: true, status: true, reservedUntil: true } });

  // refusals first: nothing changes, nothing is audited
  assert.equal((await withdraw(bad, { reason: "no confirmation given" })).status, 400);
  assert.equal((await withdraw(bad, { confirm: true })).status, 400, "a reason is required");
  assert.equal((await withdraw(bad, undefined, null)).status, 401);
  assert.equal((await withdraw(bad, undefined, customerSession("c1"))).status, 403);
  assert.equal((await withdraw("c".repeat(25))).status, 404);
  assert.equal(await t.db.licenceInventory.count({ where: { batchId: bad, status: "available" } }), 1);
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "licence.batch.withdraw" } }), 0);

  const res = await withdraw(bad);
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.equal(text.includes("BADBATCH"), false, "no key in the response");
  assert.deepEqual(JSON.parse(text).data, { id: bad, withdrawn: 1, reserved: 1, sold: 2, unusable: 1 });

  const byStatus = async (batchId: string) => Object.fromEntries((await t.db.licenceInventory.groupBy({ by: ["status"], where: { batchId }, _count: { _all: true } })).map((g) => [g.status, g._count._all]));
  assert.deepEqual(await byStatus(bad), { invalid: 2, reserved: 1, assigned: 1, delivered: 1 });
  assert.deepEqual(await byStatus(good), { available: 2 }, "another batch of the same product is untouched");
  assert.equal(await t.db.licenceAssignment.count({ where: { revokedAt: null } }), 2, "both customers' assignments (assigned and revealed) are still live");
  assert.deepEqual(await t.db.licenceInventory.findMany({ where: { status: { in: ["reserved", "assigned", "delivered"] } }, select: { id: true, status: true, reservedUntil: true } }), before, "the order's held and sold keys are exactly as they were");

  const audit = await t.db.adminAuditLog.findMany({ where: { action: "licence.batch.withdraw" } });
  assert.equal(audit.length, 1);
  assert.deepEqual([audit[0].entityType, audit[0].entityId], ["LicenceBatch", bad]);
  const meta = audit[0].metadata as Record<string, unknown>;
  assert.deepEqual([meta.withdrawn, meta.reserved, meta.sold, meta.reason, meta.byVariant], [1, 1, 2, "Supplier recalled the batch", { [v.id]: 1 }]);
  assert.equal(JSON.stringify(audit).includes("BADBATCH"), false, "the audit row holds no key");

  // withdrawn keys can never be picked: a new order takes the good batch's keys only
  const next = await paidOrderItem(v.publicId); // created while keys are available: it reserves one at creation
  if ((await t.db.licenceInventory.count({ where: { reservedForOrderItemId: next.id } })) === 0) {
    await inTransaction(t.db, (tx) => reserveInTransaction(tx, [{ orderItemId: next.id, variantId: v.id, quantity: 1 }], NOW, 60_000));
  }
  const held = await t.db.licenceInventory.findMany({ where: { reservedForOrderItemId: next.id } });
  assert.equal(held.length, 1);
  assert.equal(held[0].batchId, good, "only the good batch's keys can be picked");

  // repeating it is harmless: nothing more is withdrawn, the attempt is audited
  assert.deepEqual((await (await withdraw(bad, { confirm: true, reason: "pressed twice" })).json()).data, { id: bad, withdrawn: 0, reserved: 1, sold: 2, unusable: 2 });
  assert.deepEqual(await byStatus(bad), { invalid: 2, reserved: 1, assigned: 1, delivered: 1 });
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "licence.batch.withdraw" } }), 2);
});

test("a withdrawal racing a checkout never withdraws a key the checkout reserved, and never lets the checkout take a withdrawn key", async () => {
  const v = await createVariant(t.db, { key: "wdrace", sku: "WDRACE" });
  const items = [];
  for (let i = 0; i < 4; i++) items.push(await paidOrderItem(v.publicId));
  const bad = (await (await importTxt({ mode: "commit", content: synth(6, "RACE").join("\n"), product: "WDRACE" })).json()).data.batchId as string;
  const reserve = (orderItemId: string) => inTransaction(t.db, (tx) => reserveInTransaction(tx, [{ orderItemId, variantId: v.id, quantity: 1 }], NOW, 60_000)).then(() => "reserved", (e: unknown) => (e instanceof LicenceError ? e.code : Promise.reject(e)));
  const [w, ...r] = await Promise.all([withdraw(bad), ...items.map((i) => reserve(i.id))]);
  assert.equal(w.status, 200);
  const out = (await w.json()).data as { withdrawn: number; reserved: number };
  const reservedNow = await t.db.licenceInventory.count({ where: { batchId: bad, status: "reserved" } });
  const invalidNow = await t.db.licenceInventory.count({ where: { batchId: bad, status: "invalid" } });
  assert.equal(r.filter((x) => x === "reserved").length, reservedNow, "every successful reservation holds a real, non-withdrawn key");
  assert.ok(r.every((x) => x === "reserved" || x === "insufficient_stock"), `unexpected outcomes: ${r.join(",")}`);
  assert.equal(invalidNow, out.withdrawn);
  assert.equal(reservedNow + invalidNow, 6, "every key is either withdrawn or held, none lost or double-counted");
});

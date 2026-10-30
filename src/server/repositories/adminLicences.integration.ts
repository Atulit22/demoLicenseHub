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
  assert.deepEqual((await ok.json()).data, { processed: 3, imported: 2, duplicates: 0, invalid: 1 });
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
  assert.deepEqual((await again.json()).data, { processed: 2, imported: 1, duplicates: 1, invalid: 0 });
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

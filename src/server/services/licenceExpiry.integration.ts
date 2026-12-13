// Supplier-confirmed licence expiry (business rule D-10) on real PostgreSQL through the real handlers (a throw-away server, never DATABASE_URL):
// what the import accepts and refuses, that a key past its expiry is never sold or delivered, how an administrator records, corrects and clears a
// date (audited, validated, permissioned), and what the customer is told. Nothing ever extends an expiry by itself. The test clock is
// fixtures.NOW (2030-01-15T10:00:00Z); keys are obviously synthetic.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { buildAdminApi } from "../admin/api";
import { inTransaction } from "../db/prisma";
import { setLogSink } from "../logger";
import { assignInTransaction, countAvailable } from "../repositories/licences";
import { inventoryViolations } from "../testing/invariants";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, CONSENT, createCustomer, createVariant, ENABLED_ENV, staffFulfil, NOW, SITE, testDeps } from "../testing/fixtures";
import { buildHandlers } from "./handlers";
import { buildSupportHandlers } from "./supportHandlers";

let t: TestDatabase;
let variantId: string;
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
  await t.db.adminUser.create({ data: { id: "test-staff", email: "staff@example.test", name: "Test Staff", role: "admin", status: "active", passwordHash: "x" } });
  variantId = (await createVariant(t.db, { key: "exp", sku: "EXP-SKU", priceCents: 10_000 })).id;
});

const shop = () => buildHandlers(testDeps(t.db, { env: ENABLED_ENV }));
const admin = (role: "admin" | "super_admin" = "super_admin") => buildAdminApi(testDeps(t.db, { env: ENABLED_ENV, session: { kind: "admin", id: role === "admin" ? "test-staff" : "test-admin", role } }) as never);
const anonAdmin = () => buildAdminApi(testDeps(t.db, { env: ENABLED_ENV, session: null }) as never);
const ctx = (params: Record<string, string>) => ({ params: Promise.resolve(params) });
const json = async (r: Response) => (await r.clone().json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
function req(method: string, path: string, o: { body?: unknown; as?: string } = {}): Request {
  const headers: Record<string, string> = { origin: SITE, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.as ? { "x-test-session": o.as } : {}) };
  return new Request(`${SITE}${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
}
const hours = (n: number) => new Date(NOW.getTime() + n * 3_600_000);
const iso = (d: Date) => d.toISOString().replace(".000Z", "Z");

async function importCsv(content: string, extra: Record<string, unknown> = {}, mode: "preview" | "commit" = "commit") {
  return admin().licenceImport(req("POST", "/api/admin/licences/import", { body: { mode, format: "csv", content, ...extra } }));
}
async function stock(n: number, prefix = "EXP-KEY") {
  const csv = ["product,license_key", ...Array.from({ length: n }, (_, i) => `EXP-SKU,${prefix}-${String(i + 1).padStart(4, "0")}`)].join("\n");
  assert.equal((await importCsv(csv, { purchaseReference: "SUP-INV-1" })).status, 201);
  return t.db.licenceInventory.findMany({ where: { variantId }, orderBy: { createdAt: "asc" }, select: { id: true } });
}
/** Gives a stocked key an expiry directly (the import refuses a date already past, so tests that need one set it here). */
const setExpiry = (id: string, at: Date | null) => t.db.licenceInventory.update({ where: { id }, data: { expiresAt: at, expiryRef: at ? "SUP-CONFIRM-1" : null } });
const expiryRoute = (id: string, body: unknown, a = admin()) => a.licenceExpiryPost(req("POST", `/api/admin/licences/${id}/expiry`, { body }), ctx({ id }));

// ---------- import ----------

test("import: a row's expiry and reference are stored; the batch's purchase reference confirms rows that name none; keys stay out of every response", async () => {
  const csv = [
    "product,license_key,expires,expiry_ref",
    "EXP-SKU,EXPIMP-KEY-0001,2031-03-01T00:00:00Z,SUP-MAIL-9",
    "EXP-SKU,EXPIMP-KEY-0002,2031-03-01T02:00:00+02:00,",
    "EXP-SKU,EXPIMP-KEY-0003,,",
  ].join("\n");
  const preview = await importCsv(csv, { purchaseReference: "PO-77" }, "preview");
  assert.equal(preview.status, 200);
  const previewText = await preview.text();
  assert.ok(!previewText.includes("EXPIMP-KEY"), "no key comes back");
  assert.deepEqual(JSON.parse(previewText).data.counts, { processed: 3, ready: 3, duplicateInFile: 0, alreadyStocked: 0, invalid: 0 });
  assert.equal(await t.db.licenceInventory.count(), 0, "a preview stores nothing");

  assert.equal((await importCsv(csv, { purchaseReference: "PO-77" })).status, 201);
  const keys = await t.db.licenceInventory.findMany({ orderBy: { createdAt: "asc" }, select: { expiresAt: true, expiryRef: true } });
  const byRef = new Map(keys.map((k) => [k.expiryRef, k.expiresAt?.toISOString()]));
  assert.equal(byRef.get("SUP-MAIL-9"), "2031-03-01T00:00:00.000Z", "the row's own reference");
  assert.equal(byRef.get("PO-77"), "2031-03-01T00:00:00.000Z", "the batch's purchase reference, and the +02:00 offset read as the exact UTC instant");
  assert.equal(keys.filter((k) => k.expiresAt === null && k.expiryRef === null).length, 1, "a row with no expiry records none");
});

test("import: a bare date, a missing reference and an expiry already past are refused per row, and the other rows still import after the admin accepts the skip", async () => {
  const csv = [
    "product,license_key,expires,expiry_ref",
    "EXP-SKU,EXPBAD-KEY-0001,2031-03-01,REF-1",
    "EXP-SKU,EXPBAD-KEY-0002,2031-03-01T00:00:00Z,",
    `EXP-SKU,EXPBAD-KEY-0003,${iso(hours(-1))},REF-1`,
    "EXP-SKU,EXPBAD-KEY-0004,2031-03-01T00:00:00Z,REF-1",
  ].join("\n");
  const preview = (await json(await importCsv(csv, {}, "preview"))).data;
  assert.deepEqual(preview.counts, { processed: 4, ready: 1, duplicateInFile: 0, alreadyStocked: 0, invalid: 3 });
  const reasons = (preview.rows as { line: number; reason: string }[]).map((r) => r.reason).join(" | ");
  assert.match(reasons, /full UTC timestamp/);
  assert.match(reasons, /confirmation reference/);
  assert.match(reasons, /already passed/);
  assert.equal((await importCsv(csv)).status, 409, "skipping rows needs an explicit acceptance");
  assert.equal((await importCsv(csv, { acceptSkipped: true })).status, 201);
  assert.equal(await t.db.licenceInventory.count(), 1);
});

test("the database refuses an expiry without its supplier reference, and a reference without an expiry", async () => {
  const [key] = await stock(1);
  await assert.rejects(() => t.sql(`UPDATE "LicenceInventory" SET "expiresAt" = now() + interval '1 day' WHERE id = $1`, [key.id]), /LicenceInventory_expiry_confirmed/);
  await assert.rejects(() => t.sql(`UPDATE "LicenceInventory" SET "expiryRef" = 'X' WHERE id = $1`, [key.id]), /LicenceInventory_expiry_confirmed/);
});

// ---------- an expired key is never sold or delivered ----------

/** A real checkout: basket, then order (which reserves the keys). `status` is where it ended: the basket's or, when the basket accepted it, the order's. */
async function placeOrder(email: string, quantity: number, n: number) {
  const id = await createCustomer(t.db, email);
  const as = `customer:${id}`;
  await shop().cartCreate(req("POST", "/api/cart", { as, body: {} }));
  const add = await shop().cartItemsPost(req("POST", "/api/cart/items", { as, body: { variantId: "test-exp", quantity } }));
  if (add.status >= 300) return { as, order: add, status: add.status };
  const order = await shop().ordersPost(new Request(`${SITE}/api/orders`, { method: "POST", headers: { origin: SITE, "content-type": "application/json", "x-test-session": as, "idempotency-key": `order-key-${String(n).padStart(4, "0")}` }, body: JSON.stringify({ billingAddress: ADDRESS, consent: CONSENT }) }));
  return { as, order, status: order.status };
}

test("an expired key is not counted and not sold; a key expiring exactly now is expired; keys without a date are unaffected", async () => {
  const [past, boundary, future, none] = await stock(4);
  await setExpiry(past.id, hours(-1));
  await setExpiry(boundary.id, NOW);
  await setExpiry(future.id, hours(24 * 365));
  assert.equal(await countAvailable(t.db, variantId, NOW), 2, "only the future-dated key and the key with no date count");

  const first = await placeOrder("alice@example.test", 2, 1);
  assert.equal(first.status, 201);
  const held = await t.db.licenceInventory.findMany({ where: { status: "reserved" }, select: { id: true } });
  assert.deepEqual(held.map((k) => k.id).sort(), [future.id, none.id].sort(), "the two unexpired keys, and no expired one");

  const second = await placeOrder("bob@example.test", 1, 2);
  assert.ok(second.status >= 400 && second.status < 500, `the next buyer is refused (${second.status}), not given an expired key`);
  assert.equal(await t.db.licenceInventory.count({ where: { status: { in: ["reserved", "assigned", "delivered"] } } }), 2);
  assert.deepEqual(await inventoryViolations(t), []);
});

test("a key whose term ends while it is held for an order is never assigned: the assignment is refused and nothing is delivered", async () => {
  const [key] = await stock(1);
  await setExpiry(key.id, hours(1));
  assert.equal((await placeOrder("alice@example.test", 1, 1)).status, 201);
  const item = await t.db.orderItem.findFirstOrThrow({ select: { id: true } });
  await t.db.licenceInventory.update({ where: { id: key.id }, data: { reservedUntil: hours(3) } }); // the hold outlasts the licence
  await assert.rejects(() => inTransaction(t.db, (tx) => assignInTransaction(tx, item.id, hours(2))), /passed its supplier-confirmed expiry/);
  assert.equal(await t.db.licenceAssignment.count(), 0, "nothing was assigned");
  // the same key is still assignable before its expiry: the guard is about the instant, not the key
  assert.deepEqual(await inTransaction(t.db, (tx) => assignInTransaction(tx, item.id, hours(0.5))), [key.id]);
});

// ---------- administrator: record, correct, clear ----------

test("an administrator records, corrects and clears an expiry; each change is audited with before and after and never holds a key", async () => {
  const [key] = await stock(1, "EXPADM-KEY");
  const set = await expiryRoute(key.id, { confirm: true, expiresAt: "2031-06-30T12:00:00Z", ref: "SUP-MAIL-1", reason: "Supplier confirmed by email" });
  assert.equal(set.status, 200);
  assert.deepEqual((await json(set)).data, { id: key.id, expiresAt: "2031-06-30T12:00:00.000Z", expiryRef: "SUP-MAIL-1" });

  const fix = await expiryRoute(key.id, { confirm: true, expiresAt: "2031-07-31T12:00:00Z", ref: "SUP-MAIL-2", reason: "Supplier corrected the date" }, admin("admin"));
  assert.equal(fix.status, 200, "an ordinary administrator (licences:manage) may correct a date");

  const clear = await expiryRoute(key.id, { confirm: true, expiresAt: null, reason: "Date was recorded against the wrong key" });
  assert.equal(clear.status, 200);
  const row = await t.db.licenceInventory.findUniqueOrThrow({ where: { id: key.id }, select: { expiresAt: true, expiryRef: true, status: true } });
  assert.deepEqual(row, { expiresAt: null, expiryRef: null, status: "available" }, "only the date changed");

  const audits = await t.db.adminAuditLog.findMany({ where: { action: { in: ["licence.expiry.set", "licence.expiry.clear"] } }, orderBy: { createdAt: "asc" } });
  assert.deepEqual(audits.map((a) => a.action), ["licence.expiry.set", "licence.expiry.set", "licence.expiry.clear"]);
  const second = audits[1].metadata as { from: { expiresAt: string; ref: string }; to: { expiresAt: string; ref: string }; reason: string };
  assert.deepEqual([second.from.ref, second.to.ref, second.to.expiresAt], ["SUP-MAIL-1", "SUP-MAIL-2", "2031-07-31T12:00:00.000Z"]);
  assert.ok(!JSON.stringify(audits).includes("EXPADM-KEY"), "no key in the audit trail");
});

test("the admin endpoint refuses what it should: no confirm, a bare date, no reference, a reference with a removal, an unknown key, anonymous callers", async () => {
  const [key] = await stock(1);
  const good = { confirm: true, expiresAt: "2031-06-30T12:00:00Z", ref: "SUP-1", reason: "Supplier confirmed" };
  for (const [name, body] of [
    ["no confirm", { ...good, confirm: undefined }],
    ["bare date", { ...good, expiresAt: "2031-06-30" }],
    ["no zone", { ...good, expiresAt: "2031-06-30T12:00:00" }],
    ["impossible date", { ...good, expiresAt: "2031-02-30T12:00:00Z" }],
    ["no reference", { ...good, ref: undefined }],
    ["no expiresAt", { confirm: true, reason: "Supplier confirmed" }],
    ["reference with a removal", { confirm: true, expiresAt: null, ref: "SUP-1", reason: "Supplier confirmed" }],
    ["no reason", { ...good, reason: undefined }],
    ["unknown field", { ...good, status: "available" }],
  ] as const) {
    assert.equal((await expiryRoute(key.id, body)).status, 400, name);
  }
  assert.equal((await expiryRoute("no-such-key", good)).status, 404);
  assert.equal((await expiryRoute(key.id, good, anonAdmin() as never)).status, 401);
  assert.equal((await t.db.licenceInventory.findUniqueOrThrow({ where: { id: key.id } })).expiresAt, null, "every refusal changed nothing");
  assert.equal(await t.db.adminAuditLog.count({ where: { action: { startsWith: "licence.expiry" } } }), 0);
});

// ---------- the customer's view ----------

test("the customer's licence list carries the supplier-confirmed expiry (UTC) and nothing the customer should not see", async () => {
  const [key] = await stock(1, "EXPCUS-KEY");
  const buyerId = await createCustomer(t.db, "alice@example.test");
  const as = `customer:${buyerId}`;
  await shop().cartCreate(req("POST", "/api/cart", { as, body: {} }));
  await shop().cartItemsPost(req("POST", "/api/cart/items", { as, body: { variantId: "test-exp", quantity: 1 } }));
  const created = await shop().ordersPost(new Request(`${SITE}/api/orders`, { method: "POST", headers: { origin: SITE, "content-type": "application/json", "x-test-session": as, "idempotency-key": "order-key-0001" }, body: JSON.stringify({ billingAddress: ADDRESS, consent: CONSENT }) }));
  const order = (await json(created)).order as { id: string };
  const pay = await json(await shop().paymentsPost(new Request(`${SITE}/api/payments`, { method: "POST", headers: { origin: SITE, "content-type": "application/json", "x-test-session": as, "idempotency-key": "pay-key-0001" }, body: JSON.stringify({ orderId: order.id }) })));
  const providerPaymentId = new URL(pay.redirectUrl).searchParams.get("payment")!;
  assert.equal((await shop().devFakePayment(req("POST", "/api/dev/fake-payment", { body: { providerPaymentId, outcome: "paid" } }))).status, 200);
  assert.equal((await staffFulfil(t.db, order.id)).ok, true); // payment never delivers; staff select the key

  const list = async () => (await json(await shop().licencesGet(req("GET", `/api/orders/${order.id}/licences`, { as }), ctx({ id: order.id })))).items[0].licences as { id: string; expiresAt: string | null }[];
  assert.equal((await list())[0].expiresAt, null, "no date recorded: none shown, none invented");
  await expiryRoute(key.id, { confirm: true, expiresAt: "2031-06-30T12:00:00Z", ref: "SUP-1", reason: "Supplier confirmed" });
  assert.equal((await list())[0].expiresAt, "2031-06-30T12:00:00.000Z");
  const text = JSON.stringify(await json(await shop().licencesGet(req("GET", `/api/orders/${order.id}/licences`, { as }), ctx({ id: order.id }))));
  assert.ok(!text.includes("SUP-1") && !text.includes("EXPCUS-KEY"), "neither the supplier's reference nor the key is in the list");
});

// ---------- the first reveal of an expired, never-shown key is blocked (decision of 17 Nov 2026) ----------

/** A paid, fulfilled order of one unit through the real checkout and the fake provider. Returns the customer, the order and the one assignment. */
async function boughtKey(email: string, n: number) {
  const id = await createCustomer(t.db, email);
  const as = `customer:${id}`;
  const h = (extra: Record<string, string> = {}) => ({ origin: SITE, "content-type": "application/json", "x-test-session": as, ...extra });
  await shop().cartCreate(new Request(`${SITE}/api/cart`, { method: "POST", headers: h(), body: "{}" }));
  await shop().cartItemsPost(new Request(`${SITE}/api/cart/items`, { method: "POST", headers: h(), body: JSON.stringify({ variantId: "test-exp", quantity: 1 }) }));
  const order = (await json(await shop().ordersPost(new Request(`${SITE}/api/orders`, { method: "POST", headers: h({ "idempotency-key": `order-key-${String(n).padStart(4, "0")}` }), body: JSON.stringify({ billingAddress: ADDRESS, consent: CONSENT }) })))).order as { id: string };
  const pay = await json(await shop().paymentsPost(new Request(`${SITE}/api/payments`, { method: "POST", headers: h({ "idempotency-key": `pay-key-${String(n).padStart(4, "0")}` }), body: JSON.stringify({ orderId: order.id }) })));
  const providerPaymentId = new URL(pay.redirectUrl).searchParams.get("payment")!;
  assert.equal((await shop().devFakePayment(req("POST", "/api/dev/fake-payment", { body: { providerPaymentId, outcome: "paid" } }))).status, 200);
  assert.equal((await staffFulfil(t.db, order.id)).ok, true); // payment never delivers; staff select the key
  const list = async () => (await json(await shop().licencesGet(req("GET", `/api/orders/${order.id}/licences`, { as }), ctx({ id: order.id })))).items[0].licences as { id: string; status: string; expiresAt: string | null; revealBlocked: boolean }[];
  const [assignment] = await list();
  const reveal = () => shop().licenceReveal(req("POST", `/api/orders/${order.id}/licences/${assignment.id}/reveal`, { as, body: {} }), ctx({ id: order.id, assignmentId: assignment.id }));
  const inventoryId = (await t.db.licenceAssignment.findUniqueOrThrow({ where: { id: assignment.id }, select: { inventoryId: true } })).inventoryId;
  return { as, order, assignmentId: assignment.id, inventoryId, list, reveal };
}
const accessActions = async () => (await t.db.licenceAccessLog.findMany({ orderBy: { createdAt: "asc" }, select: { action: true } })).map((r) => r.action);

test("a key never shown whose term has ended cannot be revealed: refused with support instructions, no key in the answer, not delivered, and the attempt is recorded", async () => {
  await stock(2, "EXPREV-KEY");
  const b = await boughtKey("alice@example.test", 1);
  await setExpiry(b.inventoryId, hours(-1)); // the supplier-confirmed term ended before it was ever shown

  const listed = (await b.list())[0];
  assert.deepEqual([listed.status, listed.revealBlocked, listed.expiresAt], ["assigned", true, hours(-1).toISOString()], "the list says it cannot be shown, and why");
  const res = await b.reveal();
  assert.equal(res.status, 409);
  const body = await json(res);
  assert.equal(body.error.code, "licence_expired");
  assert.match(body.error.message, /cannot be shown/);
  assert.match(body.error.message, /contact support/i);
  assert.match(body.error.message, /replacement or a refund/);
  assert.ok(!JSON.stringify(body).includes("EXPREV-KEY") && !JSON.stringify(body).includes("licenceKey"), "no key in the answer");
  assert.equal((await t.db.licenceInventory.findUniqueOrThrow({ where: { id: b.inventoryId } })).status, "assigned", "it was not delivered");
  assert.deepEqual(await accessActions(), ["reveal_blocked_expired"], "the attempt is recorded; no reveal is");
  assert.deepEqual(await inventoryViolations(t), []);
});

test("a key the customer was ALREADY shown stays viewable after its expiry, however many times they ask", async () => {
  await stock(1, "EXPSHOWN-KEY");
  const b = await boughtKey("alice@example.test", 1);
  await setExpiry(b.inventoryId, hours(24)); // not expired yet
  const first = await b.reveal();
  assert.equal(first.status, 200);
  const shown = (await json(first)).licenceKey as string;
  assert.match(shown, /EXPSHOWN-KEY/);

  await setExpiry(b.inventoryId, hours(-1)); // the term ends afterwards
  const row = (await b.list())[0];
  assert.deepEqual([row.status, row.revealBlocked, row.expiresAt], ["delivered", false, hours(-1).toISOString()], "viewable, with the expiry shown");
  for (let i = 0; i < 2; i++) {
    const again = await b.reveal();
    assert.equal(again.status, 200);
    assert.equal((await json(again)).licenceKey, shown, "the same key");
  }
  assert.ok(!(await accessActions()).includes("reveal_blocked_expired"));
});

test("the boundary: a key expiring exactly now is blocked; one expiring a millisecond later is shown", async () => {
  await stock(2, "EXPEDGE-KEY");
  const a = await boughtKey("alice@example.test", 1);
  await setExpiry(a.inventoryId, NOW);
  assert.equal((await a.reveal()).status, 409);
  const b = await boughtKey("bob@example.test", 2);
  await setExpiry(b.inventoryId, new Date(NOW.getTime() + 1));
  assert.equal((await b.reveal()).status, 200);
});

test("only the owner is told anything: another customer and a visitor still get 404 and 401, never the expiry message", async () => {
  await stock(1, "EXPOWN-KEY");
  const b = await boughtKey("alice@example.test", 1);
  await setExpiry(b.inventoryId, hours(-1));
  const stranger = `customer:${await createCustomer(t.db, "mallory@example.test")}`;
  const other = await shop().licenceReveal(req("POST", `/api/orders/${b.order.id}/licences/${b.assignmentId}/reveal`, { as: stranger, body: {} }), ctx({ id: b.order.id, assignmentId: b.assignmentId }));
  assert.equal(other.status, 404);
  assert.ok(!JSON.stringify(await json(other)).includes("expired"));
  const visitor = await shop().licenceReveal(req("POST", `/api/orders/${b.order.id}/licences/${b.assignmentId}/reveal`, { body: {} }), ctx({ id: b.order.id, assignmentId: b.assignmentId }));
  assert.equal(visitor.status, 401);
});

// ---------- the way out: support, replacement, refund, and the admin override ----------

const sup = () => buildSupportHandlers(testDeps(t.db, { env: ENABLED_ENV }));
const adminAs = (role: "admin" | "super_admin" = "super_admin") => buildAdminApi(testDeps(t.db, { env: ENABLED_ENV, session: { kind: "admin", id: role === "admin" ? "test-staff" : "test-admin", role } }) as never);
const decide = (ticketId: string, body: unknown, a = adminAs()) => a.licenceReportDecisionPost(req("POST", `/api/admin/support/${ticketId}/licence-decision`, { body }), ctx({ id: ticketId }));
const report = (b: { as: string; order: { id: string }; assignmentId: string }) => sup().reportLicence(req("POST", `/api/orders/${b.order.id}/licences/${b.assignmentId}/report`, { as: b.as, body: { description: "My licence key has expired and cannot be shown." } }), ctx({ id: b.order.id, assignmentId: b.assignmentId }));

test("the customer can ask support about a blocked key; an administrator replaces it from UNEXPIRED stock; the new key can be shown; everything is audited without a key", async () => {
  await stock(2, "EXPSUP-KEY");
  const b = await boughtKey("alice@example.test", 1);
  await setExpiry(b.inventoryId, hours(-1));

  const opened = await report(b);
  assert.equal(opened.status, 201, "the blocked key can be reported");
  const ticketId = (await json(opened)).ticket.id as string;

  const chosen = (await t.db.licenceInventory.findFirstOrThrow({ where: { status: "available", expiresAt: null }, select: { id: true } })).id; // staff choose it: nothing is picked automatically
  const done = await decide(ticketId, { confirm: true, decision: "replace", replacementInventoryId: chosen, note: "Sorry: the supplier's term had ended. Here is a fresh key." });
  assert.equal(done.status, 200);
  const old = await t.db.licenceInventory.findUniqueOrThrow({ where: { id: b.inventoryId }, select: { status: true } });
  assert.equal(old.status, "invalid", "the expired key is withdrawn");
  const [fresh] = await b.list();
  assert.equal(fresh.revealBlocked, false);
  assert.equal(fresh.expiresAt, null, "the replacement has no recorded expiry");
  const assignmentNow = (await json(await shop().licencesGet(req("GET", `/api/orders/${b.order.id}/licences`, { as: b.as }), ctx({ id: b.order.id })))).items[0].licences[0].id as string;
  const shown = await shop().licenceReveal(req("POST", `/api/orders/${b.order.id}/licences/${assignmentNow}/reveal`, { as: b.as, body: {} }), ctx({ id: b.order.id, assignmentId: assignmentNow }));
  assert.equal(shown.status, 200, "the replacement can be shown");
  assert.match((await json(shown)).licenceKey as string, /EXPSUP-KEY/);
  const audit = await t.db.adminAuditLog.findMany({ where: { action: "licence_report.decide" } });
  assert.equal(audit.length, 1);
  assert.ok(!JSON.stringify(audit).includes("EXPSUP-KEY"), "no key in the audit trail");
  assert.deepEqual(await inventoryViolations(t), []);
});

test("a key never shown and NOT blocked still cannot be reported as faulty (the rule is unchanged)", async () => {
  await stock(1, "EXPPLAIN-KEY");
  const b = await boughtKey("alice@example.test", 1);
  const res = await report(b);
  assert.ok(res.status >= 400 && res.status < 500, `refused (${res.status})`);
  assert.equal(await t.db.licenceReport.count(), 0);
});

test("replacement never hands out another expired key: when only expired stock remains the decision is refused and nothing changes", async () => {
  const keys = await stock(2, "EXPONLY-KEY");
  const b = await boughtKey("alice@example.test", 1);
  await setExpiry(b.inventoryId, hours(-1));
  for (const k of keys) if (k.id !== b.inventoryId) await setExpiry(k.id, hours(-2)); // the rest of the stock has expired too
  const ticketId = (await json(await report(b))).ticket.id as string;
  const expiredSpare = keys.find((k) => k.id !== b.inventoryId)!.id;
  const refused = await decide(ticketId, { confirm: true, decision: "replace", replacementInventoryId: expiredSpare, note: "Trying to replace it." });
  assert.equal(refused.status, 409);
  assert.equal((await t.db.licenceInventory.findUniqueOrThrow({ where: { id: expiredSpare } })).status, "available", "the expired spare was not assigned");
  assert.equal((await t.db.licenceInventory.findUniqueOrThrow({ where: { id: b.inventoryId } })).status, "assigned", "unchanged");
  assert.equal(await t.db.licenceReport.count({ where: { status: "open" } }), 1, "the report is still open for a refund or a different decision");
});

test("admin override by correcting the date: with the supplier's reference it unblocks the reveal; it needs licences:manage, and is audited; customers and visitors cannot", async () => {
  await stock(1, "EXPFIX-KEY");
  const b = await boughtKey("alice@example.test", 1);
  await setExpiry(b.inventoryId, hours(-1));
  assert.equal((await b.reveal()).status, 409);

  const body = { confirm: true, expiresAt: "2031-01-01T00:00:00Z", ref: "SUP-CORRECTION-9", reason: "Supplier confirmed the printed date was wrong" };
  const route = (a: { licenceExpiryPost: (r: Request, c: { params: Promise<Record<string, string>> }) => Promise<Response> }) => a.licenceExpiryPost(new Request(`${SITE}/api/admin/licences/${b.inventoryId}/expiry`, { method: "POST", headers: { origin: SITE, "content-type": "application/json" }, body: JSON.stringify(body) }), ctx({ id: b.inventoryId }));
  const asCustomer = buildAdminApi(testDeps(t.db, { env: ENABLED_ENV, session: { kind: "customer", id: "someone" } }) as never);
  const asVisitor = buildAdminApi(testDeps(t.db, { env: ENABLED_ENV, session: null }) as never);
  assert.equal((await route(asCustomer as never)).status, 403, "a customer session cannot");
  assert.equal((await route(asVisitor as never)).status, 401, "a visitor cannot");
  assert.equal((await b.reveal()).status, 409, "still blocked after the refusals");
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "licence.expiry.set" } }), 0);

  assert.equal((await route(adminAs("admin") as never)).status, 200, "an administrator with licences:manage can");
  assert.equal((await b.reveal()).status, 200, "the key can now be shown");
  const [row] = await t.db.adminAuditLog.findMany({ where: { action: "licence.expiry.set" } });
  assert.equal(row.adminId, "test-staff");
  assert.equal((row.metadata as { to: { ref: string } }).to.ref, "SUP-CORRECTION-9");
});

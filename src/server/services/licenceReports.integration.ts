// Defective licence keys on real PostgreSQL (src/server/testing/testdb.ts: a throw-away server, never DATABASE_URL) through the real handlers:
// who may report which key, what an administrator's decision does to the key, the inventory and the order line, that no key is ever assigned
// twice or shown anywhere but the customer's own reveal, and that a refusal changes nothing. Payments use the fake provider (no Stripe, no email sent:
// emails are rows in the outbox).

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { buildAdminApi } from "../admin/api";
import { setLogSink } from "../logger";
import { inventoryViolations } from "../testing/invariants";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { ADDRESS, CONSENT, createCustomer, createVariant, ENABLED_ENV, SITE, testDeps } from "../testing/fixtures";
import { buildHandlers } from "./handlers";
import { buildSupportHandlers } from "./supportHandlers";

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
  await t.db.adminUser.create({ data: { id: "test-admin", email: "root@example.test", name: "Test Root", role: "super_admin", status: "active", passwordHash: "x" } });
  await t.db.adminUser.create({ data: { id: "test-staff", email: "staff@example.test", name: "Test Staff", role: "admin", status: "active", passwordHash: "x" } });
});

const shop = () => buildHandlers(testDeps(t.db, { env: ENABLED_ENV }));
const sup = () => buildSupportHandlers(testDeps(t.db, { env: ENABLED_ENV }));
const admin = (id = "test-admin", role: "admin" | "super_admin" = "super_admin") => buildAdminApi(testDeps(t.db, { env: ENABLED_ENV, session: { kind: "admin", id, role } }) as never);
const anonAdmin = () => buildAdminApi(testDeps(t.db, { env: ENABLED_ENV, session: null }) as never);
const ctx = (params: Record<string, string>) => ({ params: Promise.resolve(params) });
const json = async (r: Response) => (await r.clone().json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function req(method: string, path: string, o: { body?: unknown; as?: string; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { origin: SITE, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.as ? { "x-test-session": o.as } : {}), ...o.headers };
  return new Request(`${SITE}${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
}

/** The plaintext of every key the tests stock: none of it may appear anywhere but in a customer's own reveal. */
const KEYS = ["RPT-KEY-AAA1", "RPT-KEY-BBB2", "RPT-KEY-CCC3", "RPT-KEY-DDD4"];

async function stock(keys: string[]) {
  const csv = ["product,license_key,region", ...keys.map((k) => `RPT-SKU,${k},`)].join("\n");
  assert.equal((await admin().licenceImport(req("POST", "/api/admin/licences/import", { body: { mode: "commit", format: "csv", content: csv, purchaseReference: "SUP-INV-77" } }))).status, 201);
}
async function buyer(email: string) {
  const id = await createCustomer(t.db, email);
  return { id, as: `customer:${id}` };
}
/** A paid, fulfilled order of one unit through the real checkout and the fake provider. */
async function paidOrder(who: { as: string }) {
  await shop().cartCreate(req("POST", "/api/cart", { as: who.as, body: {} }));
  await shop().cartItemsPost(req("POST", "/api/cart/items", { as: who.as, body: { variantId: "test-rpt", quantity: 1 } }));
  const o = (await json(await shop().ordersPost(req("POST", "/api/orders", { as: who.as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: { "idempotency-key": "order-key-0001" } })))).order;
  const pay = await json(await shop().paymentsPost(req("POST", "/api/payments", { as: who.as, body: { orderId: o.id }, headers: { "idempotency-key": "pay-key-0001" } })));
  const providerPaymentId = new URL(pay.redirectUrl).searchParams.get("payment")!;
  assert.equal((await shop().devFakePayment(req("POST", "/api/dev/fake-payment", { body: { providerPaymentId, outcome: "paid" } }))).status, 200);
  return o as { id: string; orderNumber: string };
}
const licences = async (who: { as: string }, orderId: string) => (await json(await shop().licencesGet(req("GET", `/api/orders/${orderId}/licences`, { as: who.as }), ctx({ id: orderId })))).items[0].licences as { id: string; status: string; report: { ticketNumber: string } | null }[];
const reveal = async (who: { as: string }, orderId: string, assignmentId: string) => shop().licenceReveal(req("POST", `/api/orders/${orderId}/licences/${assignmentId}/reveal`, { as: who.as, body: {} }), ctx({ id: orderId, assignmentId }));
const report = (who: { as: string }, orderId: string, assignmentId: string, description = "The activation says the key is not valid.") => sup().reportLicence(req("POST", `/api/orders/${orderId}/licences/${assignmentId}/report`, { as: who.as, body: { description } }), ctx({ id: orderId, assignmentId }));
const decide = (ticketId: string, body: unknown, a = admin()) => a.licenceReportDecisionPost(req("POST", `/api/admin/support/${ticketId}/licence-decision`, { body }), ctx({ id: ticketId }));
const OK = { confirm: true, note: "We checked it with the supplier." };

/** A buyer who has bought one unit and been shown the key. */
async function shownKey(email = "alice@example.test") {
  const who = await buyer(email);
  const order = await paidOrder(who);
  const [l] = await licences(who, order.id);
  const shown = await json(await reveal(who, order.id, l.id));
  return { who, order, assignmentId: l.id, key: shown.licenceKey as string };
}

/** No licence key appears in any text LicenseHub keeps about the report: messages, audit trail, fulfilment trail, outbox, exceptions. */
async function assertNoKeyAnywhere() {
  const dump = JSON.stringify([
    await t.db.supportMessage.findMany(),
    await t.db.supportTicket.findMany(),
    await t.db.adminAuditLog.findMany(),
    await t.db.fulfilmentEvent.findMany(),
    await t.db.emailOutbox.findMany(),
    await t.db.opsException.findMany(),
    await t.db.licenceReport.findMany(),
  ]);
  for (const k of KEYS) assert.ok(!dump.includes(k), `a key (${k}) appeared in the report trail`);
}
const clean = async () => assert.deepEqual(await inventoryViolations(t), []);

// reset() (above) empties every table, so the variant is re-created for each test
beforeEach(async () => {
  await createVariant(t.db, { key: "rpt", sku: "RPT-SKU", priceCents: 10_000 });
});

test("only the owner can report, only a key they have been shown, once; the report changes no key and shows none", async () => {
  await stock(KEYS.slice(0, 3));
  const alice = await buyer("alice@example.test");
  const mallory = await buyer("mallory@example.test");
  const order = await paidOrder(alice);
  const [l] = await licences(alice, order.id);
  assert.equal(l.status, "assigned");

  assert.equal((await report(alice, order.id, l.id)).status, 409, "a key never shown cannot be judged");
  assert.equal((await json(await report(alice, order.id, l.id))).error.code, "not_delivered");
  await reveal(alice, order.id, l.id);

  assert.equal((await report(mallory, order.id, l.id)).status, 404, "someone else's key");
  assert.equal((await sup().reportLicence(req("POST", `/api/orders/${order.id}/licences/${l.id}/report`, { body: { description: "no session at all" } }), ctx({ id: order.id, assignmentId: l.id }))).status, 401);
  for (const bad of [{}, { description: "short" }, { description: "x".repeat(2001) }, { description: "long enough text", key: "RPT-KEY-AAA1" }]) {
    assert.equal((await sup().reportLicence(req("POST", `/api/orders/${order.id}/licences/${l.id}/report`, { as: alice.as, body: bad }), ctx({ id: order.id, assignmentId: l.id }))).status, 400, JSON.stringify(bad));
  }
  assert.equal(await t.db.licenceReport.count(), 0, "refusals and bad bodies created nothing");

  const keyBefore = await t.db.licenceInventory.findMany({ select: { id: true, status: true }, orderBy: { id: "asc" } });
  const res = await report(alice, order.id, l.id);
  assert.equal(res.status, 201);
  const ticket = (await json(res)).ticket as { id: string; number: string };
  assert.match(ticket.number, /^SUP-/);
  assert.deepEqual(await t.db.licenceInventory.findMany({ select: { id: true, status: true }, orderBy: { id: "asc" } }), keyBefore, "reporting changes no key");
  const row = await t.db.supportTicket.findUniqueOrThrow({ where: { id: ticket.id }, include: { licenceReport: true } });
  assert.deepEqual([row.category, row.orderId, row.licenceReport?.status, row.licenceReport?.assignmentId], ["licence_key", order.id, "open", l.id]);
  assert.equal((await licences(alice, order.id))[0].report?.ticketNumber, ticket.number, "the customer sees the key has an open report");

  const again = await report(alice, order.id, l.id);
  assert.deepEqual([again.status, (await json(again)).error.code], [409, "already_reported"]);
  assert.equal(await t.db.licenceReport.count(), 1);
  await assertNoKeyAnywhere();
  await clean();
});

test("two simultaneous reports of one key make exactly one report", async () => {
  await stock(KEYS.slice(0, 2));
  const a = await shownKey();
  const results = await Promise.all([1, 2, 3, 4].map(() => report(a.who, a.order.id, a.assignmentId)));
  const statuses = results.map((r) => r.status).sort();
  assert.deepEqual(statuses, [201, 409, 409, 409]);
  assert.equal(await t.db.licenceReport.count(), 1);
  assert.equal(await t.db.supportTicket.count(), 1);
});

test("replace: the old key is withdrawn for good, a DIFFERENT key of the same product is assigned to the same line, and the customer reveals it as usual", async () => {
  await stock(KEYS.slice(0, 3));
  const a = await shownKey();
  const ticket = (await json(await report(a.who, a.order.id, a.assignmentId))).ticket as { id: string };
  const oldInv = await t.db.licenceAssignment.findUniqueOrThrow({ where: { id: a.assignmentId }, select: { inventoryId: true, orderItemId: true } });
  const availableBefore = await t.db.licenceInventory.count({ where: { status: "available" } });

  const res = await decide(ticket.id, { ...OK, decision: "replace" });
  assert.equal(res.status, 200, JSON.stringify(await json(res)));
  const out = (await json(res)).data;
  assert.equal(out.status, "replaced");

  const oldKey = await t.db.licenceInventory.findUniqueOrThrow({ where: { id: oldInv.inventoryId } });
  assert.equal(oldKey.status, "invalid", "the reported key is out of circulation");
  const oldAssignment = await t.db.licenceAssignment.findUniqueOrThrow({ where: { id: a.assignmentId } });
  assert.ok(oldAssignment.revokedAt, "its assignment is withdrawn");
  const fresh = await t.db.licenceAssignment.findUniqueOrThrow({ where: { id: out.replacementAssignmentId }, include: { inventory: true } });
  assert.notEqual(fresh.inventoryId, oldInv.inventoryId);
  assert.equal(fresh.orderItemId, oldInv.orderItemId, "same order line");
  assert.equal(fresh.inventory.variantId, oldKey.variantId, "same product");
  assert.equal(fresh.inventory.status, "assigned", "not yet shown: delivered only when the customer reveals it");
  assert.equal(fresh.revokedAt, null);
  assert.equal(await t.db.licenceInventory.count({ where: { status: "available" } }), availableBefore - 1, "exactly one key left the pool");
  assert.equal(await t.db.licenceInventory.count({ where: { status: "invalid" } }), 1, "the old key did not return to the pool");

  // what the customer sees now
  const list = await licences(a.who, a.order.id);
  assert.deepEqual(list.map((x) => x.id), [out.replacementAssignmentId], "only the replacement is listed");
  assert.equal((await reveal(a.who, a.order.id, a.assignmentId)).status, 404, "the withdrawn key can no longer be revealed");
  const shown = await json(await reveal(a.who, a.order.id, out.replacementAssignmentId));
  assert.ok(typeof shown.licenceKey === "string" && shown.licenceKey !== a.key, "a different key");
  assert.equal((await t.db.licenceInventory.findUniqueOrThrow({ where: { id: fresh.inventoryId } })).status, "delivered");

  // the record
  const rep = await t.db.licenceReport.findUniqueOrThrow({ where: { ticketId: ticket.id } });
  assert.deepEqual([rep.status, rep.replacementAssignmentId, rep.decidedByEmail], ["replaced", out.replacementAssignmentId, "root@example.test"]);
  const audit = await t.db.adminAuditLog.findMany({ where: { action: "licence_report.decide" } });
  assert.equal(audit.length, 1);
  assert.equal((audit[0].metadata as { replacementLicenceId: string }).replacementLicenceId, fresh.inventoryId);
  const trail = await t.db.fulfilmentEvent.findMany({ where: { orderId: a.order.id }, select: { type: true } });
  assert.ok(trail.some((e) => e.type === "licence_revoked") && trail.filter((e) => e.type === "licence_assigned").length === 2);
  const msgs = await t.db.supportMessage.findMany({ where: { ticketId: ticket.id }, orderBy: { createdAt: "asc" } });
  assert.deepEqual(msgs.map((m) => [m.author, m.internal]), [["customer", false], ["staff", false]]);
  assert.match(msgs[1].body, /replaced the licence key/);
  assert.equal((await t.db.supportTicket.findUniqueOrThrow({ where: { id: ticket.id } })).status, "answered");
  // the customer's own ticket view carries the outcome (and nothing staff-internal)
  const seen = (await json(await sup().get(req("GET", `/api/support/tickets/${ticket.id}`, { as: a.who.as }), ctx({ id: ticket.id })))).ticket;
  assert.equal(seen.licenceReport.status, "replaced");
  assert.ok(!JSON.stringify(seen).includes(a.key), "the ticket view never carries a key");
  const mail = await t.db.emailOutbox.findMany({ where: { dedupeKey: `licence-report-decided:${rep.id}` } });
  assert.equal(mail.length, 1);
  assert.equal(mail[0].toEmail, "alice@example.test");

  // a second decision is refused and changes nothing
  const again = await decide(ticket.id, { ...OK, decision: "replace" });
  assert.deepEqual([again.status, (await json(again)).error.code], [409, "conflict"]);
  assert.equal(await t.db.licenceAssignment.count(), 2);
  assert.equal(await t.db.licenceInventory.count({ where: { status: "invalid" } }), 1);
  await clean();
  // keys appear only in the customer's own reveal responses above
  await assertNoKeyAnywhere();
});

test("replace with nothing in stock changes NOTHING (the reported key stays as it was); then the key can be withdrawn without a replacement", async () => {
  await stock(KEYS.slice(0, 1));
  const a = await shownKey();
  const ticket = (await json(await report(a.who, a.order.id, a.assignmentId))).ticket as { id: string };
  assert.equal(await t.db.licenceInventory.count({ where: { status: "available" } }), 0);

  const refused = await decide(ticket.id, { ...OK, decision: "replace" });
  assert.equal(refused.status, 409);
  assert.match((await json(refused)).error.message, /no available key/i);
  const key = await t.db.licenceAssignment.findUniqueOrThrow({ where: { id: a.assignmentId }, include: { inventory: true } });
  assert.deepEqual([key.revokedAt, key.inventory.status], [null, "delivered"]);
  assert.equal((await t.db.licenceReport.findUniqueOrThrow({ where: { ticketId: ticket.id } })).status, "open");
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "licence_report.decide" } }), 0);
  assert.equal(await t.db.emailOutbox.count({ where: { template: "support_reply" } }), 0, "the customer was not told anything false");

  const done = await decide(ticket.id, { ...OK, decision: "invalidate" });
  assert.equal(done.status, 200);
  assert.equal((await json(done)).data.status, "invalidated");
  const after = await t.db.licenceAssignment.findUniqueOrThrow({ where: { id: a.assignmentId }, include: { inventory: true } });
  assert.ok(after.revokedAt);
  assert.equal(after.inventory.status, "invalid");
  assert.equal(await t.db.licenceAssignment.count(), 1, "no replacement was assigned");
  assert.deepEqual(await licences(a.who, a.order.id), [], "the customer holds no live key on that line");
  await clean();
  await assertNoKeyAnywhere();
});

test("decline: nothing about the key changes, the customer is told, and the key can be reported again later", async () => {
  await stock(KEYS.slice(0, 2));
  const a = await shownKey();
  const ticket = (await json(await report(a.who, a.order.id, a.assignmentId))).ticket as { id: string };
  const before = await t.db.licenceInventory.findMany({ select: { id: true, status: true }, orderBy: { id: "asc" } });
  const res = await decide(ticket.id, { ...OK, decision: "decline", note: "The key activates on our test machine; please check the region." });
  assert.equal(res.status, 200);
  assert.deepEqual(await t.db.licenceInventory.findMany({ select: { id: true, status: true }, orderBy: { id: "asc" } }), before);
  assert.equal((await t.db.licenceAssignment.findUniqueOrThrow({ where: { id: a.assignmentId } })).revokedAt, null);
  const rep = await t.db.licenceReport.findUniqueOrThrow({ where: { ticketId: ticket.id } });
  assert.equal(rep.status, "declined");
  const staff = await t.db.supportMessage.findMany({ where: { ticketId: ticket.id, author: "staff" } });
  assert.match(staff[0].body, /check the region/);
  assert.equal((await licences(a.who, a.order.id))[0].report, null, "no open report any more");
  assert.equal((await report(a.who, a.order.id, a.assignmentId, "It still does not work after changing region.")).status, 201, "a declined key can be reported again");
  await clean();
});

test("closing the ticket withdraws an open report, which an administrator can then no longer act on", async () => {
  await stock(KEYS.slice(0, 2));
  const a = await shownKey();
  const ticket = (await json(await report(a.who, a.order.id, a.assignmentId))).ticket as { id: string };
  assert.equal((await sup().close(req("POST", `/api/support/tickets/${ticket.id}/close`, { as: a.who.as, body: {} }), ctx({ id: ticket.id }))).status, 200);
  assert.equal((await t.db.licenceReport.findUniqueOrThrow({ where: { ticketId: ticket.id } })).status, "withdrawn");
  const res = await decide(ticket.id, { ...OK, decision: "replace" });
  assert.equal(res.status, 409);
  assert.equal(await t.db.licenceInventory.count({ where: { status: "invalid" } }), 0);
  assert.equal((await report(a.who, a.order.id, a.assignmentId)).status, 201, "and the key can be reported again");
});

test("two administrators deciding the same report at once: exactly one wins, one replacement, one withdrawn key", async () => {
  await stock(KEYS);
  const a = await shownKey();
  const ticket = (await json(await report(a.who, a.order.id, a.assignmentId))).ticket as { id: string };
  const results = await Promise.all([decide(ticket.id, { ...OK, decision: "replace" }), decide(ticket.id, { ...OK, decision: "replace" }, admin("test-staff", "admin")), decide(ticket.id, { ...OK, decision: "invalidate" })]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409]);
  assert.ok((await t.db.licenceInventory.count({ where: { status: "invalid" } })) === 1);
  assert.ok((await t.db.licenceAssignment.count()) <= 2);
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "licence_report.decide" } }), 1);
  await clean();
});

test("two customers' reports racing for the LAST spare key: one is replaced, the other is told there is no stock; the spare is never assigned twice", async () => {
  await stock(KEYS.slice(0, 3)); // two sold, one spare
  const a = await shownKey("alice@example.test");
  const b = await shownKey("bob@example.test");
  const ta = (await json(await report(a.who, a.order.id, a.assignmentId))).ticket as { id: string };
  const tb = (await json(await report(b.who, b.order.id, b.assignmentId))).ticket as { id: string };
  assert.equal(await t.db.licenceInventory.count({ where: { status: "available" } }), 1);
  const results = await Promise.all([decide(ta.id, { ...OK, decision: "replace" }), decide(tb.id, { ...OK, decision: "replace" })]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const loser = results.findIndex((r) => r.status === 409);
  assert.match((await json(results[loser])).error.message, /no available key/i);
  assert.equal(await t.db.licenceInventory.count({ where: { status: "available" } }), 0);
  assert.equal(await t.db.licenceInventory.count({ where: { status: "invalid" } }), 1, "only the winner's old key was withdrawn");
  assert.equal(await t.db.licenceAssignment.count(), 3, "two originals and one replacement; the spare was assigned once");
  assert.equal(await t.db.licenceReport.count({ where: { status: "open" } }), 1, "the loser's report is still open for a person to handle");
  await clean();
});

test("authorization: anonymous gets 401, a bad body or an unknown ticket changes nothing, an ordinary administrator may decide, a customer may not", async () => {
  await stock(KEYS.slice(0, 2));
  const a = await shownKey();
  const ticket = (await json(await report(a.who, a.order.id, a.assignmentId))).ticket as { id: string };
  assert.equal((await decide(ticket.id, { ...OK, decision: "replace" }, anonAdmin())).status, 401);
  const customerSide = await admin().licenceReportDecisionPost(req("POST", `/api/admin/support/${ticket.id}/licence-decision`, { as: a.who.as, body: { ...OK, decision: "replace" } }), ctx({ id: ticket.id }));
  assert.ok([401, 403].includes(customerSide.status), `a customer session is refused (${customerSide.status})`);
  for (const bad of [{ decision: "replace", note: "Replacing it now" }, { ...OK, decision: "refund" }, { ...OK }, { ...OK, decision: "replace", note: "no" }, { ...OK, decision: "replace", licenceKey: "RPT-KEY-AAA1" }, null]) {
    assert.equal((await decide(ticket.id, bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await decide("nosuchticket000000000000", { ...OK, decision: "decline" })).status, 404);
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "licence_report.decide" } }), 0);
  assert.equal((await t.db.licenceReport.findUniqueOrThrow({ where: { ticketId: ticket.id } })).status, "open");
  assert.equal((await decide(ticket.id, { ...OK, decision: "replace" }, admin("test-staff", "admin"))).status, 200, "licences:manage + support:manage are held by an ordinary administrator");
});

test("while the payment's refunds are on hold at the provider, a replacement is refused; withdrawing without a replacement is still possible", async () => {
  await stock(KEYS.slice(0, 3));
  const a = await shownKey();
  const ticket = (await json(await report(a.who, a.order.id, a.assignmentId))).ticket as { id: string };
  const payment = await t.db.payment.findFirstOrThrow({ where: { orderId: a.order.id } });
  await t.db.providerCase.create({ data: { provider: payment.provider, kind: "dispute", providerObjectId: "du_test_hold", classification: "dispute", status: "open", paymentId: payment.id, orderId: a.order.id, amountCents: payment.amountCents, currency: payment.currency, providerStatus: "needs_response", holdsPayment: true, observedAt: new Date(), lastEventId: "evt_test" } });
  const refused = await decide(ticket.id, { ...OK, decision: "replace" });
  assert.equal(refused.status, 409);
  assert.match((await json(refused)).error.message, /refund or dispute case/i);
  assert.equal(await t.db.licenceInventory.count({ where: { status: "invalid" } }), 0, "nothing changed");
  assert.equal((await decide(ticket.id, { ...OK, decision: "invalidate" })).status, 200);
  await clean();
});

test("a key that was already withdrawn cannot be replaced again, and an order that was refunded holds no key to report", async () => {
  await stock(KEYS.slice(0, 3));
  const a = await shownKey();
  const ticket = (await json(await report(a.who, a.order.id, a.assignmentId))).ticket as { id: string };
  // the key is withdrawn by another route while the report waits (a full refund revokes it)
  await t.sql(`UPDATE "LicenceInventory" SET status = 'revoked' WHERE id = (SELECT "inventoryId" FROM "LicenceAssignment" WHERE id = $1)`, [a.assignmentId]);
  await t.sql(`UPDATE "LicenceAssignment" SET "revokedAt" = now() WHERE id = $1`, [a.assignmentId]);
  const res = await decide(ticket.id, { ...OK, decision: "replace" });
  assert.equal(res.status, 409);
  assert.match((await json(res)).error.message, /no longer a live key/i);
  assert.equal(await t.db.licenceAssignment.count(), 1, "no replacement was assigned");
  assert.equal((await decide(ticket.id, { ...OK, decision: "decline", note: "Already withdrawn with your refund." })).status, 200, "a decline can still be recorded");
  assert.equal((await report(a.who, a.order.id, a.assignmentId)).status, 409, "a withdrawn key cannot be reported");
});

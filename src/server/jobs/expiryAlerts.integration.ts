// Expiring-stock alerts (rule D-10) on real PostgreSQL through the real job and the real admin settings endpoint: which keys are announced (unsold keys with a
// RECORDED expiry inside the warning period, nothing else), that the same key is announced once per period, that a corrected date or a different period announces
// again, that the threshold is configurable and validated, that nothing carries a key, and that an announcement is recorded only when it was queued. The test
// clock is fixtures.NOW (2030-01-15T10:00:00Z); keys are obviously synthetic.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { buildAdminApi } from "../admin/api";
import { unconfiguredPaymentProvider } from "../commerce/payment";
import { MemoryMailTransport } from "../mail/transport";
import { buildHandlers } from "../services/handlers";
import { ADDRESS, CONSENT, createCustomer, createVariant, ENABLED_ENV, NOW, SITE, testDeps } from "../testing/fixtures";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { jobNamed, runJob, type JobContext } from "./index";

let t: TestDatabase;
before(async () => {
  t = await startTestDatabase();
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  await t.sql(`DROP TRIGGER IF EXISTS test_fail_outbox ON "EmailOutbox"`);
  await t.reset();
  await t.db.adminUser.create({ data: { id: "test-admin", email: "root@example.test", name: "Test Root", role: "super_admin", status: "active", passwordHash: "x" } });
});

const DAY = 86_400_000;
const at = (days: number) => new Date(NOW.getTime() + days * DAY);
const env = { ...ENABLED_ENV, OPS_ALERT_EMAIL: "ops@example.test" } as Record<string, string | undefined>;
const ctx = (now: Date, e = env): JobContext => ({ db: t.db, now: () => now, mail: new MemoryMailTransport(), payments: unconfiguredPaymentProvider, env: e });
const run = async (now: Date = NOW, e = env) => {
  const out = await runJob(jobNamed("alertOperators")!, "manual", ctx(now, e));
  assert.equal(out.status, "succeeded", JSON.stringify(out));
  return out.status === "succeeded" ? out.summary : {};
};
const mails = () => t.db.emailOutbox.findMany({ where: { template: "licence_expiring_alert" } });
const exceptions = () => t.db.opsException.findMany({ where: { type: "licence_expiring" }, orderBy: { createdAt: "asc" } });
const alertRows = () => t.db.licenceExpiryAlert.count();

let n = 0;
const CIPHER = "SECRET-CIPHERTEXT-DO-NOT-LEAK";
/** One unsold key with a recorded expiry (or none). The ciphertext and fingerprint are recognisable so a leak is detectable. */
async function key(variantId: string, o: { expiresAt?: Date | null; status?: "available" | "reserved" | "assigned" | "delivered" | "invalid" | "revoked"; reservedUntil?: Date | null } = {}) {
  const expiresAt = o.expiresAt === undefined ? null : o.expiresAt;
  return t.db.licenceInventory.create({
    data: { variantId, keyCiphertext: `${CIPHER}-${++n}`, keyFingerprint: `FINGERPRINT-DO-NOT-LEAK-${n}`, status: o.status ?? "available", reservedUntil: o.reservedUntil ?? null, expiresAt, expiryRef: expiresAt ? "SUP-CONFIRM-1" : null },
    select: { id: true },
  });
}
const stock = (variantId: string, count: number) => Promise.all(Array.from({ length: count }, () => key(variantId)));
const admin = () => buildAdminApi(testDeps(t.db, { env: ENABLED_ENV, session: { kind: "admin", id: "test-admin", role: "super_admin" } }) as never);
const patchSettings = (body: unknown) => admin().settingsPatch(new Request(`${SITE}/api/admin/settings`, { method: "PATCH", headers: { origin: SITE, "content-type": "application/json" }, body: JSON.stringify(body) }));

// ---------- what is announced ----------

test("an unsold key inside the warning period is announced once, to the operators, with product and stock facts and no key material", async () => {
  const v = await createVariant(t.db, { key: "exp1", name: "Expiring Office", sku: "EXP1-SKU" });
  await key(v.id, { expiresAt: at(10) });
  await stock(v.id, 4);
  const first = await run();
  assert.deepEqual([first.expiringProducts, first.expiringKeys, first.expiringEmailsQueued], [1, 1, 1]);
  await run(at(0.01));
  await run(at(1));
  assert.equal((await exceptions()).length, 1, "one exception however often the job runs");
  assert.equal((await mails()).length, 1, "one email");
  assert.equal(await alertRows(), 1);

  const [mail] = await mails();
  assert.equal(mail.toEmail, "ops@example.test");
  assert.match(mail.subject, /nearing expiry/);
  assert.match(mail.textBody, /Expiring Office/);
  assert.match(mail.textBody, /EXP1-SKU/);
  assert.match(mail.textBody, /1 unsold key expire within 30 days/);
  assert.match(mail.textBody, /2030-01-25 10:00 UTC/, "the date is the recorded one");
  assert.match(mail.textBody, /4 other unsold keys remain sellable/);
  const [ex] = await exceptions();
  assert.equal(ex.severity, "warning");
  const everything = JSON.stringify([await mails(), await exceptions(), await t.db.licenceExpiryAlert.findMany(), await t.db.adminAuditLog.findMany()]);
  assert.ok(!everything.includes(CIPHER) && !everything.includes("FINGERPRINT-DO-NOT-LEAK"), "no ciphertext or fingerprint anywhere");
});

test("keys beyond the window and keys with no recorded expiry are never announced, and no date is invented", async () => {
  const v = await createVariant(t.db, { key: "exp2" });
  await key(v.id, { expiresAt: at(31) });
  await key(v.id, { expiresAt: at(400) });
  await stock(v.id, 3);
  const s = await run();
  assert.deepEqual([s.expiringProducts, s.expiringKeys, s.expiringEmailsQueued], [0, 0, 0]);
  assert.equal(await alertRows(), 0);
  assert.equal((await mails()).length, 0);
  assert.equal(await t.db.licenceInventory.count({ where: { variantId: v.id, expiresAt: null } }), 3, "the keys without a date still have none");
});

test("the window edge: exactly now + the warning period is announced, one millisecond later is not", async () => {
  const v = await createVariant(t.db, { key: "edge" });
  await key(v.id, { expiresAt: at(30) });
  await key(v.id, { expiresAt: new Date(at(30).getTime() + 1) });
  assert.equal((await run()).expiringKeys, 1);
});

/** A real checkout of one unit: the order reserves a key (status reserved, held for the order). */
async function holdOneKey() {
  const shop = buildHandlers(testDeps(t.db, { env: ENABLED_ENV }));
  const as = `customer:${await createCustomer(t.db, "holder@example.test")}`;
  const h = { origin: SITE, "content-type": "application/json", "x-test-session": as };
  await shop.cartCreate(new Request(`${SITE}/api/cart`, { method: "POST", headers: h, body: "{}" }));
  const add = await shop.cartItemsPost(new Request(`${SITE}/api/cart/items`, { method: "POST", headers: h, body: JSON.stringify({ variantId: "test-states", quantity: 1 }) }));
  assert.ok(add.status < 300, `add to basket: ${add.status}`);
  const order = await shop.ordersPost(new Request(`${SITE}/api/orders`, { method: "POST", headers: { ...h, "idempotency-key": "order-key-0001" }, body: JSON.stringify({ billingAddress: ADDRESS, consent: CONSENT }) }));
  assert.equal(order.status, 201);
}

test("only UNSOLD keys count: available keys and lapsed holds do; a key held for an order, and withdrawn keys, do not", async () => {
  const v = await createVariant(t.db, { key: "states" });
  const when = at(5);
  await key(v.id, { expiresAt: when });
  await key(v.id, { expiresAt: when });
  await key(v.id, { expiresAt: when });
  await key(v.id, { expiresAt: when, status: "invalid" });
  await key(v.id, { expiresAt: when, status: "revoked" });
  await holdOneKey(); // one of the three available keys is now held for an order, with a live hold
  const held = await t.db.licenceInventory.findFirstOrThrow({ where: { status: "reserved" }, select: { id: true } });
  const first = await run();
  assert.equal(first.expiringKeys, 2, "the held key is not unsold stock; the other two available keys are");
  assert.equal(await t.db.licenceExpiryAlert.count({ where: { inventoryId: held.id } }), 0);
  // the hold lapses (the buyer never paid): the key is sellable again, so it is now announced too
  await t.db.licenceInventory.update({ where: { id: held.id }, data: { reservedUntil: at(-1) } });
  assert.equal((await run(at(0.01))).expiringKeys, 1);
  assert.equal(await alertRows(), 3);
});

test("an unsold key that has ALREADY expired is announced as expired (it cannot be sold) and is counted apart from the approaching ones", async () => {
  const v = await createVariant(t.db, { key: "expired" });
  await key(v.id, { expiresAt: at(-3) });
  await key(v.id, { expiresAt: at(9) });
  await stock(v.id, 2);
  const s = await run();
  assert.equal(s.expiringKeys, 2);
  const [mail] = await mails();
  assert.match(mail.textBody, /1 unsold key expire within 30 days; 1 unsold key has already expired and cannot be sold/);
  const [ex] = await exceptions();
  assert.deepEqual([(ex.detail as { expiring: number }).expiring, (ex.detail as { expired: number }).expired], [1, 1]);
});

test("one exception per product, however many keys: three expiring keys of one product make one line, and a second product its own", async () => {
  const a = await createVariant(t.db, { key: "agg-a", name: "Product A" });
  const b = await createVariant(t.db, { key: "agg-b", name: "Product B" });
  for (const d of [5, 6, 7]) await key(a.id, { expiresAt: at(d) });
  await key(b.id, { expiresAt: at(8) });
  const s = await run();
  assert.deepEqual([s.expiringProducts, s.expiringKeys, s.expiringEmailsQueued], [2, 4, 1]);
  assert.equal((await exceptions()).length, 2);
  const [mail] = await mails();
  assert.match(mail.textBody, /Product A[^\n]*3 unsold keys expire/);
  assert.match(mail.textBody, /Product B[^\n]*1 unsold key expire/);
  assert.equal(mail.textBody.split("Product A").length - 1, 1, "Product A appears once");
});

test("severity: critical when no other unsold key remains sellable beyond the window, warning when some do", async () => {
  const last = await createVariant(t.db, { key: "sev-last", name: "Last Chance" });
  await key(last.id, { expiresAt: at(2) });
  const plenty = await createVariant(t.db, { key: "sev-plenty", name: "Plenty Left" });
  await key(plenty.id, { expiresAt: at(2) });
  await stock(plenty.id, 5);
  await run();
  const severityOf = async (name: string) => (await exceptions()).find((e) => e.summary.startsWith(name))?.severity;
  assert.equal(await severityOf("Last Chance"), "critical");
  assert.equal(await severityOf("Plenty Left"), "warning");
  assert.match((await mails())[0].textBody, /NO other unsold keys remain: the product will run out/);
});

// ---------- once per key and period ----------

test("the same key is not announced again for the same period, but a CORRECTED expiry date is a new period and announces again", async () => {
  const v = await createVariant(t.db, { key: "period" });
  const k = await key(v.id, { expiresAt: at(10) });
  await run();
  await run(at(2));
  assert.equal(await alertRows(), 1);
  // the supplier corrects the date (an administrator records it through the audited endpoint)
  const fix = await admin().licenceExpiryPost(new Request(`${SITE}/api/admin/licences/${k.id}/expiry`, { method: "POST", headers: { origin: SITE, "content-type": "application/json" }, body: JSON.stringify({ confirm: true, expiresAt: at(12).toISOString().replace(".000Z", "Z"), ref: "SUP-CORRECTION", reason: "Supplier corrected the date" }) }), { params: Promise.resolve({ id: k.id }) });
  assert.equal(fix.status, 200);
  assert.equal((await run(at(3))).expiringKeys, 1, "the corrected date is announced");
  await run(at(4));
  assert.equal(await alertRows(), 2);
  assert.equal((await mails()).length, 2);
});

test("the warning period is configurable: widening it announces keys that were outside, once; a different period is a new period", async () => {
  const v = await createVariant(t.db, { key: "cfg" });
  await key(v.id, { expiresAt: at(10) }); // inside 30 and 90
  await key(v.id, { expiresAt: at(60) }); // inside 90 only
  assert.equal((await run()).expiringKeys, 1, "default period of 30 days");

  const set = await patchSettings({ expiryWarningDays: 90 });
  assert.equal(set.status, 200);
  assert.equal((await t.db.businessSettings.findUniqueOrThrow({ where: { id: "default" } })).expiryWarningDays, 90);
  assert.equal((await run(at(1))).expiringKeys, 2, "period 90: the 60-day key, and the 10-day key again for the new period");
  assert.equal((await run(at(2))).expiringKeys, 0, "nothing more for the same periods");
  assert.deepEqual((await t.db.licenceExpiryAlert.findMany({ select: { periodDays: true } })).map((r) => r.periodDays).sort(), [30, 90, 90]);
  assert.match((await mails()).map((m) => m.textBody).join("\n"), /expire within 90 days/);
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "settings.update" } }), 1, "the change is audited");
});

test("the threshold is validated: whole days from 1 to 365 only, and nothing changes on a refusal", async () => {
  for (const bad of [0, -1, 366, 1.5, "30", null, NaN]) assert.equal((await patchSettings({ expiryWarningDays: bad })).status, 400, String(bad));
  assert.equal((await t.db.businessSettings.findUnique({ where: { id: "default" } }))?.expiryWarningDays ?? 30, 30);
  assert.equal((await patchSettings({ expiryWarningDays: 1 })).status, 200);
  assert.equal((await patchSettings({ expiryWarningDays: 365 })).status, 200);
  await assert.rejects(() => t.sql(`UPDATE "BusinessSettings" SET "expiryWarningDays" = 0`), /expiry_warning_range/);
});

// ---------- delivery and failure ----------

test("with no operations mailbox configured the exception is still raised and nothing is emailed", async () => {
  const v = await createVariant(t.db, { key: "nomail" });
  await key(v.id, { expiresAt: at(3) });
  const s = await run(NOW, { ...ENABLED_ENV });
  assert.deepEqual([s.expiringProducts, s.expiringEmailsQueued], [1, 0]);
  assert.equal((await exceptions()).length, 1);
  assert.equal((await mails()).length, 0);
});

test("an announcement is recorded only together with its email: if queueing fails nothing is marked announced, and the next run announces it", async () => {
  const v = await createVariant(t.db, { key: "atomic" });
  await key(v.id, { expiresAt: at(3) });
  await t.sql(`CREATE OR REPLACE FUNCTION test_fail_outbox() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'outbox is down'; END; $$ LANGUAGE plpgsql`);
  await t.sql(`CREATE TRIGGER test_fail_outbox BEFORE INSERT ON "EmailOutbox" FOR EACH ROW EXECUTE FUNCTION test_fail_outbox()`);
  const failed = await runJob(jobNamed("alertOperators")!, "manual", ctx(NOW));
  assert.notEqual(failed.status, "succeeded");
  assert.equal(await alertRows(), 0, "nothing was marked as announced");
  assert.equal((await exceptions()).length, 0, "and no exception was left behind");
  await t.sql(`DROP TRIGGER test_fail_outbox ON "EmailOutbox"`);
  assert.equal((await run(at(0.01))).expiringKeys, 1, "the next run announces it");
  assert.equal((await mails()).length, 1);
});

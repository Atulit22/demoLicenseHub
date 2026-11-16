// alertOperators on real PostgreSQL: low-stock alerts fire once per crossing, close themselves on restock and fire again on the next fall;
// a new support ticket is announced once; neither email carries a customer's details.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { unconfiguredPaymentProvider } from "../commerce/payment";
import { MemoryMailTransport } from "../mail/transport";
import { createCustomer, createVariant, ENABLED_ENV, NOW } from "../testing/fixtures";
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
  await t.reset();
});

const HOUR = 3_600_000;
const at = (hours: number) => new Date(NOW.getTime() + hours * HOUR);
const env = { ...ENABLED_ENV, OPS_ALERT_EMAIL: "ops@example.test" } as Record<string, string | undefined>;
const ctx = (now: Date, e = env): JobContext => ({ db: t.db, now: () => now, mail: new MemoryMailTransport(), payments: unconfiguredPaymentProvider, env: e });
const job = () => jobNamed("alertOperators")!;
const run = async (now: Date, e = env) => {
  const out = await runJob(job(), "manual", ctx(now, e));
  assert.equal(out.status, "succeeded", JSON.stringify(out));
  return out.status === "succeeded" ? out.summary : {};
};
const outbox = (template: string) => t.db.emailOutbox.findMany({ where: { template } });
let n = 0;
const addKeys = (variantId: string, count: number) =>
  t.db.licenceInventory.createMany({ data: Array.from({ length: count }, () => ({ variantId, keyCiphertext: "test-ciphertext", keyFingerprint: `test-fp-${++n}` })) });

test("a product at its low-stock level is flagged once, with one email, however often the job runs", async () => {
  const v = await createVariant(t.db, { key: "low1" });
  await addKeys(v.id, 3);
  const first = await run(at(0));
  assert.equal(first.lowNewlyRaised, 1);
  assert.equal(first.lowEmailsQueued, 1);
  await run(at(1));
  await run(at(2));
  assert.equal(await t.db.opsException.count({ where: { type: "low_stock" } }), 1);
  const mails = await outbox("low_stock_alert");
  assert.equal(mails.length, 1);
  assert.equal(mails[0].toEmail, "ops@example.test");
  assert.match(mails[0].subject, /Low stock/);
  assert.ok(!mails[0].textBody.includes("test-ciphertext"));
});

test("restocking closes the exception, and the next fall alerts again", async () => {
  const v = await createVariant(t.db, { key: "low2" });
  await addKeys(v.id, 2);
  await run(at(0));
  await addKeys(v.id, 20);
  const restocked = await run(at(1));
  assert.equal(restocked.lowResolved, 1);
  assert.equal(await t.db.opsException.count({ where: { type: "low_stock", status: "open" } }), 0);
  await t.db.licenceInventory.updateMany({ where: { variantId: v.id }, data: { status: "invalid" } });
  const again = await run(at(2));
  assert.equal(again.lowNewlyRaised, 1);
  assert.equal((await outbox("low_stock_alert")).length, 2);
});

test("a well-stocked product raises nothing, and an out-of-stock one is critical", async () => {
  const ok = await createVariant(t.db, { key: "ok" });
  await addKeys(ok.id, 50);
  const empty = await createVariant(t.db, { key: "empty" });
  const s = await run(at(0));
  assert.equal(s.lowNewlyRaised, 1);
  const [e] = await t.db.opsException.findMany({ where: { type: "low_stock" } });
  assert.equal(e.severity, "critical");
  assert.equal((e.detail as { variantId: string }).variantId, empty.id);
});

test("with no operator address the exception is still raised and nothing is queued", async () => {
  await createVariant(t.db, { key: "noaddr" });
  const { OPS_ALERT_EMAIL: _o, ...bare } = env; // eslint-disable-line @typescript-eslint/no-unused-vars
  const s = await run(at(0), bare);
  assert.equal(s.lowNewlyRaised, 1);
  assert.equal(s.lowEmailsQueued, 0);
  assert.equal(s.ticketAlertsNotConfigured, 1);
  assert.equal(await t.db.emailOutbox.count(), 0);
});

test("a new ticket is announced once, to SUPPORT_ALERT_EMAIL when set, without the customer's details", async () => {
  const customerId = await createCustomer(t.db, "private.person@example.test");
  await t.db.supportTicket.create({ data: { number: "SUP-TEST0001", customerId, subject: "My secret subject", category: "licence_key", status: "open", lastActivityAt: NOW, createdAt: NOW } });
  const e = { ...env, SUPPORT_ALERT_EMAIL: "help@example.test" };
  assert.equal((await run(at(1), e)).ticketsNotified, 1);
  assert.equal((await run(at(2), e)).ticketsNotified, 0);
  const [m] = await outbox("ticket_alert");
  assert.equal(m.toEmail, "help@example.test");
  assert.ok(m.subject.includes("SUP-TEST0001"));
  assert.ok(!m.textBody.includes("private.person") && !m.textBody.includes("My secret subject"));
});

test("a ticket older than the window is not announced", async () => {
  const customerId = await createCustomer(t.db, "old@example.test");
  await t.db.supportTicket.create({ data: { number: "SUP-TEST0002", customerId, subject: "old", category: "other", status: "open", lastActivityAt: NOW, createdAt: NOW } });
  assert.equal((await run(at(24 * 5))).ticketsNotified, 0);
});

test("the admin outbox listing shows unsent messages first and never a recipient, subject or body", async () => {
  const { enqueueEmail, recentOutbox } = await import("../repositories/emailOutbox");
  await enqueueEmail(t.db, { template: "a_sent", to: "secret.person@example.test", subject: "Secret subject", text: "Secret body" }, NOW);
  await t.db.emailOutbox.updateMany({ data: { status: "sent", sentAt: NOW } });
  await enqueueEmail(t.db, { template: "b_pending", to: "other@example.test", subject: "S2", text: "B2" }, at(1));
  const rows = await recentOutbox(t.db);
  assert.deepEqual(rows.map((r) => r.template), ["b_pending", "a_sent"]);
  assert.ok(!JSON.stringify(rows).includes("secret.person") && !JSON.stringify(rows).includes("Secret"));
});

// ---------- job heartbeat ----------

const runAt = (jobName: string, when: Date) => t.db.jobRun.create({ data: { jobName, trigger: "schedule", status: "succeeded", startedAt: when, leaseUntil: when, finishedAt: when } });

test("a job that stopped is raised once and emailed once, and closes itself when it runs again; one that never ran is not flagged", async () => {
  await runAt("sendEmails", NOW);
  const early = await run(at(0.01));
  assert.equal(early.jobsStale, 0, "just ran");
  const s = await run(at(1)); // 60 minutes after a job that should run every minute
  assert.equal(s.jobsStale, 1, "only sendEmails ever ran: the others have no history to go stale");
  assert.equal(s.staleRaised, 1);
  assert.equal(s.staleEmailsQueued, 1);
  await run(at(1.5));
  assert.equal(await t.db.opsException.count({ where: { type: "job_stale", status: "open" } }), 1, "one exception for one stall");
  assert.equal((await outbox("job_stale_alert")).length, 1);
  await runAt("sendEmails", at(1.6));
  const back = await run(at(1.61));
  assert.equal(back.staleRecovered, 1);
  assert.equal(await t.db.opsException.count({ where: { type: "job_stale", status: "open" } }), 0);
});

test("checkIntegrity watches alertOperators", async () => {
  await runAt("alertOperators", NOW);
  const out = await runJob(jobNamed("checkIntegrity")!, "manual", ctx(at(3)));
  assert.equal(out.status, "succeeded");
  assert.equal(await t.db.opsException.count({ where: { type: "job_stale" } }), 1);
});

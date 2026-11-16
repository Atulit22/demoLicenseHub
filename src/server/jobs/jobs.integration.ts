// Job runner (I7) and email outbox (G1) on real PostgreSQL: authenticated scheduler endpoint, one run at a time per job, a run
// ledger, and an outbox that survives a rollback, a failing provider and a worker that dies mid-send.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { unconfiguredPaymentProvider } from "../commerce/payment";
import { inTransaction } from "../db/prisma";
import { MemoryMailTransport, unconfiguredTransport, type MailTransport, type OutgoingMail } from "../mail/transport";
import { buildAdminApi } from "../admin/api";
import { backoffMs, claimDue, deadEmailExceptionKey, enqueueEmail, MAX_ATTEMPTS, SEND_LEASE_MS } from "../repositories/emailOutbox";
import { startJobRun } from "../repositories/jobRuns";
import { buildJobsHandlers } from "../services/jobsHandlers";
import { createVariant, ENABLED_ENV, NOW, SITE, testDeps } from "../testing/fixtures";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { jobNamed, runJob, type JobContext, type JobDef } from "./index";

const SECRET = "j".repeat(40);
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

const MIN = 60_000;
const at = (minutes: number) => new Date(NOW.getTime() + minutes * MIN);
const ctx = (mail: MailTransport, now: Date = NOW): JobContext => ({ db: t.db, now: () => now, mail, payments: unconfiguredPaymentProvider, env: ENABLED_ENV });
const sendEmailsJob = () => jobNamed("sendEmails")!;
const draft = (n: number, extra: { dedupeKey?: string } = {}) => ({ template: "test", to: `User${n}@Example.test`, subject: `Hello ${n}`, text: `Body ${n}`, ...extra });
const rows = () => t.db.emailOutbox.findMany({ orderBy: { createdAt: "asc" } });

// ---------- the outbox ----------

test("a message committed with its business change is sent exactly once, however often the job runs", async () => {
  await inTransaction(t.db, async (tx) => {
    await tx.customer.create({ data: { email: "buyer@example.test" } }); // the business change
    await enqueueEmail(tx, draft(1), NOW);
  });
  const mail = new MemoryMailTransport();
  assert.deepEqual((await runJob(sendEmailsJob(), "manual", ctx(mail))).status, "succeeded");
  await runJob(sendEmailsJob(), "manual", ctx(mail));
  await runJob(sendEmailsJob(), "manual", ctx(mail, at(5)));
  assert.equal(mail.sent.length, 1);
  assert.equal(mail.sent[0].to, "user1@example.test", "addresses are stored lower-case");
  const [row] = await rows();
  assert.equal(row.status, "sent");
  assert.equal(row.providerMessageId, "mem-1");
  assert.equal(mail.sent[0].messageKey, row.id, "the outbox id is the provider message key");
});

test("a rolled-back business change enqueues nothing", async () => {
  await assert.rejects(
    inTransaction(t.db, async (tx) => {
      await enqueueEmail(tx, draft(1), NOW);
      throw new Error("the order failed after the email was written");
    }),
  );
  assert.equal((await rows()).length, 0);
  const mail = new MemoryMailTransport();
  await runJob(sendEmailsJob(), "manual", ctx(mail));
  assert.equal(mail.sent.length, 0);
});

test("a dedupe key makes enqueueing idempotent", async () => {
  assert.equal(await enqueueEmail(t.db, draft(1, { dedupeKey: "order-1:received" }), NOW), true);
  assert.equal(await enqueueEmail(t.db, draft(1, { dedupeKey: "order-1:received" }), NOW), false);
  assert.equal((await rows()).length, 1);
});

test("a failing provider is retried with backoff, then delivered once; attempts are recorded", async () => {
  await enqueueEmail(t.db, draft(1), NOW);
  const mail = new MemoryMailTransport();
  mail.failNext = 2;
  await runJob(sendEmailsJob(), "manual", ctx(mail, NOW));
  let [row] = await rows();
  assert.equal(row.status, "pending");
  assert.equal(row.attempts, 1);
  assert.equal(row.nextAttemptAt.getTime(), NOW.getTime() + backoffMs(1));
  assert.match(row.lastError ?? "", /simulated provider failure/);

  await runJob(sendEmailsJob(), "manual", ctx(mail, at(0.5))); // before the backoff has passed: not attempted
  assert.equal((await rows())[0].attempts, 1);

  await runJob(sendEmailsJob(), "manual", ctx(mail, at(2))); // second failure
  assert.equal((await rows())[0].attempts, 2);
  await runJob(sendEmailsJob(), "manual", ctx(mail, at(10)));
  [row] = await rows();
  assert.equal(row.status, "sent");
  assert.equal(row.attempts, 3);
  assert.equal(mail.sent.length, 1);
  assert.equal(row.lastError, null);
});

test("after the maximum attempts a message is dead, kept and visible, never silently dropped", async () => {
  await enqueueEmail(t.db, draft(1), NOW);
  const mail = new MemoryMailTransport();
  mail.failNext = 100;
  let minute = 0;
  for (let i = 0; i < MAX_ATTEMPTS + 2; i++) {
    await runJob(sendEmailsJob(), "manual", ctx(mail, at(minute)));
    minute += 24 * 60;
  }
  const [row] = await rows();
  assert.equal(row.status, "dead");
  assert.equal(row.attempts, MAX_ATTEMPTS);
  assert.equal(mail.sent.length, 0);
});

// ---------- dead letters: raised for a person, sent again on request ----------

const adminApi = (now: Date) => buildAdminApi(testDeps(t.db, { session: { kind: "admin", id: "test-admin", role: "super_admin" }, now }) as never);
const retry = (id: string, body: unknown, now: Date = NOW) =>
  adminApi(now).emailRetryPost(new Request(`${SITE}/api/admin/email-outbox/${id}/retry`, { method: "POST", headers: { origin: SITE, "content-type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });

async function killMessage(mail: MemoryMailTransport): Promise<{ id: string; minute: number }> {
  // The audit actor is read from the administrator's row: a session with no live administrator behind it is refused (403).
  await t.db.adminUser.create({ data: { id: "test-admin", email: "root@example.test", name: "Test Root", role: "super_admin", status: "active", passwordHash: "x" } });
  await enqueueEmail(t.db, { ...draft(7), template: "licence_ready", orderId: "order-77" }, NOW);
  mail.failNext = MAX_ATTEMPTS;
  let minute = 0;
  for (let i = 0; i < MAX_ATTEMPTS; i++) {
    await runJob(sendEmailsJob(), "manual", ctx(mail, at(minute)));
    minute += 24 * 60;
  }
  const [row] = await rows();
  assert.equal(row.status, "dead");
  return { id: row.id, minute };
}

test("a dead message raises ONE exception naming the template and order, never the recipient or the provider's error", async () => {
  const mail = new MemoryMailTransport();
  const { id, minute } = await killMessage(mail);
  await runJob(sendEmailsJob(), "manual", ctx(mail, at(minute))); // further runs do not raise it again
  const ex = await t.db.opsException.findMany();
  assert.equal(ex.length, 1);
  assert.deepEqual([ex[0].type, ex[0].severity, ex[0].status, ex[0].orderId, ex[0].dedupeKey], ["email_dead", "warning", "open", "order-77", deadEmailExceptionKey(id, MAX_ATTEMPTS)]);
  assert.deepEqual(ex[0].detail, { outboxId: id, template: "licence_ready", attempts: MAX_ATTEMPTS });
  const visible = JSON.stringify(ex[0]).toLowerCase();
  assert.equal(visible.includes("user7@example.test"), false, "the recipient is not copied into the exception");
  assert.equal(visible.includes("simulated provider failure"), false, "nor is the provider's error text");
});

test("an administrator sends a dead message again: one attempt, its exception closed, audited; refusals change nothing", async () => {
  const mail = new MemoryMailTransport();
  const { id, minute } = await killMessage(mail);
  const later = at(minute);
  assert.equal((await retry(id, { confirm: true }, later)).status, 400, "a reason is required");
  assert.equal((await retry(id, { reason: "provider fixed" }, later)).status, 400, "and so is the confirmation");
  assert.equal((await retry("c".repeat(25), { confirm: true, reason: "no such email" }, later)).status, 404);
  assert.equal((await rows())[0].status, "dead", "a refused request changes nothing");

  assert.equal((await retry(id, { confirm: true, reason: "SMTP credentials renewed" }, later)).status, 200);
  const row = (await rows())[0];
  assert.deepEqual([row.status, row.attempts, row.nextAttemptAt.getTime()], ["pending", MAX_ATTEMPTS, later.getTime()]);
  const ex = await t.db.opsException.findFirstOrThrow({ where: { type: "email_dead" } });
  assert.deepEqual([ex.status, ex.resolvedBy], ["resolved", "admin:test-admin"]);
  assert.match(ex.resolutionNote ?? "", /SMTP credentials renewed/);
  const audit = await t.db.adminAuditLog.findFirstOrThrow({ where: { action: "email.retry" } });
  assert.deepEqual([audit.entityType, audit.entityId], ["EmailOutbox", id]);
  assert.equal(JSON.stringify(audit.metadata).toLowerCase().includes("user7@example.test"), false, "the audit row does not copy the recipient");

  assert.equal((await retry(id, { confirm: true, reason: "pressed twice" }, later)).status, 409, "a message that is no longer dead cannot be sent again");
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "email.retry" } }), 1);

  await runJob(sendEmailsJob(), "manual", ctx(mail, later));
  assert.equal(mail.sent.length, 1, "the next run delivers it");
  assert.equal((await rows())[0].status, "sent");
  assert.equal((await retry(id, { confirm: true, reason: "already sent" }, later)).status, 409);
});

test("a worker whose send outlived its lease cannot mark a message dead (or pending) that another worker took over", async () => {
  for (const takeover of ["delivered", "still sending"] as const) {
    await t.reset();
    await enqueueEmail(t.db, draft(1), NOW);
    const [row0] = await rows();
    await t.db.emailOutbox.update({ where: { id: row0.id }, data: { attempts: MAX_ATTEMPTS - 1 } }); // this claim is the LAST attempt
    // Worker A's send is slow; meanwhile worker B reclaims the message (attempts + 1) and either delivers it or is still sending. Then A fails.
    const slowA: MailTransport = {
      delivers: true,
      send: async () => {
        await t.db.emailOutbox.update({ where: { id: row0.id }, data: takeover === "delivered" ? { attempts: { increment: 1 }, status: "sent", sentAt: NOW, providerMessageId: "worker-b", lockedUntil: null } : { attempts: { increment: 1 }, lockedUntil: at(10) } });
        throw new Error("simulated provider failure after the lease lapsed");
      },
    };
    const run = await runJob(sendEmailsJob(), "manual", ctx(slowA));
    assert.equal(run.status, "succeeded");
    const [row] = await rows();
    assert.deepEqual([row.status, row.attempts], takeover === "delivered" ? ["sent", MAX_ATTEMPTS + 1] : ["sending", MAX_ATTEMPTS + 1], `${takeover}: worker B's outcome stands`);
    assert.equal(await t.db.opsException.count(), 0, `${takeover}: no false dead-letter exception`);
    assert.equal(run.status === "succeeded" ? run.summary.dead : -1, 0);
  }
});

test("a message sent again that fails again is dead at once, with a NEW exception (the first one stays resolved)", async () => {
  const mail = new MemoryMailTransport();
  const { id, minute } = await killMessage(mail);
  const later = at(minute);
  assert.equal((await retry(id, { confirm: true, reason: "try once more" }, later)).status, 200);
  mail.failNext = 1;
  await runJob(sendEmailsJob(), "manual", ctx(mail, later));
  const row = (await rows())[0];
  assert.deepEqual([row.status, row.attempts], ["dead", MAX_ATTEMPTS + 1], "one attempt only, no new cycle of retries");
  const ex = await t.db.opsException.findMany({ where: { type: "email_dead" }, orderBy: { createdAt: "asc" } });
  assert.deepEqual(ex.map((e) => [e.status, e.dedupeKey]), [["resolved", deadEmailExceptionKey(id, MAX_ATTEMPTS)], ["open", deadEmailExceptionKey(id, MAX_ATTEMPTS + 1)]]);
});

test("a worker that dies mid-send does not lose the message: the lease lapses and another run delivers it once", async () => {
  await enqueueEmail(t.db, draft(1), NOW);
  const claimed = await claimDue(t.db, NOW, 10); // worker A claims it, then "crashes" before sending
  assert.equal(claimed.length, 1);
  const mail = new MemoryMailTransport();
  await runJob(sendEmailsJob(), "manual", ctx(mail, at(1))); // lease still held: nothing to do
  assert.equal(mail.sent.length, 0);
  await runJob(sendEmailsJob(), "manual", ctx(mail, new Date(NOW.getTime() + SEND_LEASE_MS + MIN)));
  assert.equal(mail.sent.length, 1);
  assert.equal((await rows())[0].status, "sent");
});

test("two senders running at the same moment never deliver the same message twice", async () => {
  for (let i = 0; i < 12; i++) await enqueueEmail(t.db, draft(i), NOW);
  const mail = new MemoryMailTransport();
  const slow: MailTransport = { delivers: true, send: async (m: OutgoingMail) => (await new Promise((r) => setTimeout(r, 15)), mail.send(m)) };
  // Bypass the one-run-at-a-time guard to prove the claim itself is safe (the guard is tested below).
  const job: JobDef = sendEmailsJob();
  await Promise.all([job.run(ctx(slow)), job.run(ctx(slow)), job.run(ctx(slow))]);
  assert.equal(mail.sent.length, 12);
  assert.equal(new Set(mail.sent.map((m) => m.messageKey)).size, 12);
  assert.ok((await rows()).every((r) => r.status === "sent" && r.attempts === 1));
});

test("with no provider configured nothing is claimed or failed: messages wait for one", async () => {
  await enqueueEmail(t.db, draft(1), NOW);
  const outcome = await runJob(sendEmailsJob(), "manual", ctx(unconfiguredTransport));
  assert.equal(outcome.status, "succeeded");
  if (outcome.status === "succeeded") assert.equal(outcome.summary.notDelivering, 1);
  const [row] = await rows();
  assert.deepEqual({ status: row.status, attempts: row.attempts }, { status: "pending", attempts: 0 });
});

// ---------- the runner ----------

test("a second trigger while a job is running is skipped; the run is recorded; a lapsed lease is taken over", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const slowJob: JobDef = { name: "slow", description: "", every: "", leaseMs: 5 * MIN, run: async () => (await gate, { done: 1 }) };
  const first = runJob(slowJob, "manual", ctx(new MemoryMailTransport()));
  await new Promise((r) => setTimeout(r, 100));
  const second = await runJob(slowJob, "manual", ctx(new MemoryMailTransport()));
  assert.deepEqual(second, { status: "skipped", reason: "already_running" });
  release();
  const done = await first;
  assert.equal(done.status, "succeeded");
  const [run] = await t.db.jobRun.findMany();
  assert.deepEqual({ jobName: run.jobName, status: run.status, summary: run.summary }, { jobName: "slow", status: "succeeded", summary: { done: 1 } });

  // a run that died (still "running", lease lapsed) is closed as failed and the next trigger proceeds
  await t.db.jobRun.deleteMany();
  assert.ok(await startJobRun(t.db, "slow", "manual", NOW, 5 * MIN));
  assert.equal(await startJobRun(t.db, "slow", "manual", at(1), 5 * MIN), null, "lease still live");
  assert.ok(await startJobRun(t.db, "slow", "manual", at(6), 5 * MIN), "lease lapsed: taken over");
  const states = (await t.db.jobRun.findMany({ orderBy: { startedAt: "asc" } })).map((r) => r.status);
  assert.deepEqual(states, ["failed", "running"]);
});

test("a throwing job is a recorded failure, not an unhandled error", async () => {
  const bad: JobDef = { name: "bad", description: "", every: "", leaseMs: MIN, run: async () => { throw new Error("boom"); } };
  const out = await runJob(bad, "manual", ctx(new MemoryMailTransport()));
  assert.equal(out.status, "failed");
  const [run] = await t.db.jobRun.findMany();
  assert.equal(run.status, "failed");
  assert.match(run.error ?? "", /boom/);
  // and the job can run again straight away
  assert.equal((await runJob({ ...bad, run: async () => ({}) }, "manual", ctx(new MemoryMailTransport()))).status, "succeeded");
});

// ---------- the scheduler endpoint ----------

const call = (name: string, opts: { auth?: string | null; env?: Record<string, string | undefined>; mail?: MailTransport; origin?: string } = {}) => {
  const h = buildJobsHandlers({ ...testDeps(t.db, { env: opts.env ?? { ...ENABLED_ENV, JOBS_SECRET: SECRET } }), mail: opts.mail ?? new MemoryMailTransport() });
  const headers: Record<string, string> = {};
  if (opts.auth !== null) headers.authorization = opts.auth ?? `Bearer ${SECRET}`;
  if (opts.origin) headers.origin = opts.origin;
  return h.jobRun(new Request(`http://localhost/api/internal/jobs/${name}`, { method: "POST", headers }), { params: Promise.resolve({ name }) });
};

test("the endpoint refuses callers without the secret, and is closed when no secret is configured", async () => {
  assert.equal((await call("sendEmails", { auth: null })).status, 401);
  assert.equal((await call("sendEmails", { auth: "Bearer wrong" })).status, 401);
  assert.equal((await call("sendEmails", { auth: `Bearer ${SECRET.slice(0, 39)}` })).status, 401);
  assert.equal((await call("sendEmails", { auth: SECRET })).status, 401, "a bare secret without the Bearer scheme is refused");
  for (const env of [{ ...ENABLED_ENV }, { ...ENABLED_ENV, JOBS_SECRET: "short" }]) {
    const res = await call("sendEmails", { env });
    assert.equal(res.status, 503, "no secret / a weak secret: closed, never open");
  }
  assert.equal(await t.db.jobRun.count(), 0, "a refused call runs nothing");
});

test("the endpoint runs a named job for the scheduler (no browser Origin needed) and rejects unknown names", async () => {
  await enqueueEmail(t.db, draft(1), NOW);
  const mail = new MemoryMailTransport();
  const res = await call("sendEmails", { mail });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { job: string; status: string; summary: Record<string, number> };
  assert.deepEqual({ job: body.job, status: body.status, sent: body.summary.sent }, { job: "sendEmails", status: "succeeded", sent: 1 });
  assert.equal(mail.sent.length, 1);
  assert.equal((await call("nope")).status, 404);
  assert.equal(await t.db.jobRun.count(), 1);
});

test("two simultaneous triggers of one job through the endpoint run it once", async () => {
  await enqueueEmail(t.db, draft(1), NOW);
  const sent: string[] = [];
  const slow: MailTransport = { delivers: true, send: async (m) => (await new Promise((r) => setTimeout(r, 200)), sent.push(m.messageKey), { providerMessageId: "x" }) };
  const [a, b] = await Promise.all([call("sendEmails", { mail: slow }), (async () => (await new Promise((r) => setTimeout(r, 60)), call("sendEmails", { mail: slow })))()]);
  const statuses = [(await a.json()) as { status: string }, (await b.json()) as { status: string }].map((x) => x.status).sort();
  assert.deepEqual(statuses, ["skipped", "succeeded"]);
  assert.equal(sent.length, 1);
});

test("two administrators pressing 'Send again' at once requeue the message ONCE: one 200, one 409, one audit row, one delivery", async () => {
  const mail = new MemoryMailTransport();
  const { id, minute } = await killMessage(mail);
  const later = at(minute);
  const statuses = (await Promise.all([retry(id, { confirm: true, reason: "first admin" }, later), retry(id, { confirm: true, reason: "second admin" }, later)])).map((r) => r.status).sort();
  assert.deepEqual(statuses, [200, 409]);
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "email.retry" } }), 1);
  await runJob(sendEmailsJob(), "manual", ctx(mail, later));
  await runJob(sendEmailsJob(), "manual", ctx(mail, at(minute + 60)));
  assert.equal(mail.sent.length, 1, "delivered once");
});

// ---------- integrity check ----------

test("checkIntegrity: clean data raises nothing; a violation raises ONE critical exception per set of rows; fixed data closes it", async () => {
  const integrity = () => runJob(jobNamed("checkIntegrity")!, "manual", ctx(new MemoryMailTransport()));
  const summary = async () => {
    const r = await integrity();
    assert.equal(r.status, "succeeded");
    if (r.status !== "succeeded") return {};
    const { checks, failing, raised, closed } = r.summary; // the heartbeat counts are covered in alertOperators.integration.ts
    return { checks, failing, raised, closed };
  };
  const v = await createVariant(t.db, { key: "integ", sku: "INTEG" });
  assert.deepEqual(await summary(), { checks: 15, failing: 0, raised: 0, closed: 0 });
  assert.equal(await t.db.opsException.count(), 0);

  // an impossible state the database itself does not forbid: a key stored without its encrypted value
  const bad1 = await t.db.licenceInventory.create({ data: { variantId: v.id, keyCiphertext: "", keyFingerprint: "integrity-fp-1", status: "available" }, select: { id: true } });
  assert.deepEqual(await summary(), { checks: 15, failing: 1, raised: 1, closed: 0 });
  assert.deepEqual(await summary(), { checks: 15, failing: 1, raised: 0, closed: 0 }, "the same problem seen again is the same exception");
  const [ex] = await t.db.opsException.findMany();
  assert.deepEqual([ex.type, ex.severity, ex.status], ["integrity_violation", "critical", "open"]);
  assert.deepEqual(ex.detail, { check: "key_without_ciphertext", count: 1, ids: [bad1.id] });

  // it gets worse: a different set of rows is a new exception
  await t.db.licenceInventory.create({ data: { variantId: v.id, keyCiphertext: "", keyFingerprint: "integrity-fp-2", status: "available" } });
  assert.deepEqual(await summary(), { checks: 15, failing: 1, raised: 1, closed: 0 });
  assert.equal(await t.db.opsException.count({ where: { status: "open" } }), 2);

  // a person corrects the data: the next run closes both, and nothing in the business data was touched by the job
  await t.db.licenceInventory.updateMany({ where: { keyCiphertext: "" }, data: { keyCiphertext: "corrected" } });
  assert.deepEqual(await summary(), { checks: 15, failing: 0, raised: 0, closed: 2 });
  assert.deepEqual((await t.db.opsException.findMany()).map((e) => [e.status, e.resolvedBy]), [["resolved", "system"], ["resolved", "system"]]);
  assert.equal(await t.db.licenceInventory.count({ where: { status: "available" } }), 2);
});

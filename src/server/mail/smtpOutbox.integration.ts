// LOCAL WIRE-LEVEL SMTP VERIFICATION. Not external provider verification.
//
// The real pieces, end to end, on a throw-away PostgreSQL (testdb.ts): a paid order -> staff queue the welcome email through the admin API ->
// the REAL outbox worker (jobs/sendEmails.ts through runJob) -> the REAL SMTP transport (mail/smtp.ts, nodemailer) -> a TCP socket on
// 127.0.0.1 -> a local sink (testing/smtpSink.ts) that records what arrives and can answer with a temporary failure, a permanent refusal, or a
// dropped connection. It proves the application's own SMTP wiring and its retry / dead-letter / re-send behaviour against real SMTP replies.
// It proves NOTHING about a real provider: no authentication, TLS, rate limit, SPF/DKIM/DMARC, bounce, deliverability or spam placement.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { unconfiguredPaymentProvider } from "../commerce/payment";
import { buildAdminApi } from "../admin/api";
import { jobNamed, runJob, type JobContext } from "../jobs";
import { backoffMs, MAX_ATTEMPTS } from "../repositories/emailOutbox";
import { buildHandlers } from "../services/handlers";
import { ADDRESS, CONSENT, createCustomer, createVariant, ENABLED_ENV, NOW, SITE, testDeps } from "../testing/fixtures";
import { bodyText, header, startSmtpSink, type SmtpSink } from "../testing/smtpSink";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { createSmtpTransport } from "./smtp";

const FROM = "Tresbizz <no-reply@example.test>";
let t: TestDatabase;
const sinks: SmtpSink[] = [];
before(async () => {
  t = await startTestDatabase();
});
after(async () => {
  for (const s of sinks) await s.close();
  await t.stop();
});
beforeEach(async () => {
  await t.reset();
  await t.db.adminUser.create({ data: { id: "test-admin", email: "root@example.test", name: "Test Root", role: "super_admin", status: "active", passwordHash: "x" } });
  await createVariant(t.db, { key: "smtp", sku: "SMTP-SKU", priceCents: 10_000 });
  // checkout holds a key for the order (the hold is NOT a selection: nothing is assigned until staff approve)
  const csv = ["product,license_key,region", "SMTP-SKU,SMTP-KEY-AAA1,", "SMTP-SKU,SMTP-KEY-BBB2,"].join("\n");
  assert.equal((await admin().licenceImport(req("POST", "/api/admin/licences/import", { body: { mode: "commit", format: "csv", content: csv, purchaseReference: "SUP-SMTP-1" } }))).status, 201);
});

const shop = () => buildHandlers(testDeps(t.db, { env: ENABLED_ENV }));
const admin = () => buildAdminApi(testDeps(t.db, { env: ENABLED_ENV, session: { kind: "admin", id: "test-admin", role: "super_admin" } }) as never);
const ctxp = (params: Record<string, string>) => ({ params: Promise.resolve(params) });
const json = async (r: Response) => (await r.clone().json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const req = (method: string, path: string, o: { body?: unknown; as?: string; headers?: Record<string, string> } = {}) =>
  new Request(`${SITE}${path}`, { method, headers: { origin: SITE, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.as ? { "x-test-session": o.as } : {}), ...o.headers }, body: o.body === undefined ? undefined : JSON.stringify(o.body) });

async function sink(mode: Parameters<typeof startSmtpSink>[0] = "accept") {
  const s = await startSmtpSink(mode);
  sinks.push(s);
  return s;
}
/** The worker exactly as the scheduler runs it, with the REAL SMTP transport pointed at the sink. */
function runWorker(s: { url: string }, now: Date = NOW) {
  const ctx: JobContext = { db: t.db, now: () => now, mail: createSmtpTransport({ url: s.url, from: FROM }), payments: unconfiguredPaymentProvider, env: ENABLED_ENV };
  return runJob(jobNamed("sendEmails")!, "manual", ctx);
}
const at = (ms: number) => new Date(NOW.getTime() + ms);

/** A paid order (fake provider; no key is selected or assigned). Returns the order and the buyer's address. */
async function paidOrder(email = "buyer@example.test") {
  const id = await createCustomer(t.db, email);
  const as = `customer:${id}`;
  await shop().cartCreate(req("POST", "/api/cart", { as, body: {} }));
  await shop().cartItemsPost(req("POST", "/api/cart/items", { as, body: { variantId: "test-smtp", quantity: 1 } }));
  const o = (await json(await shop().ordersPost(req("POST", "/api/orders", { as, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: { "idempotency-key": "order-smtp-0001" } })))).order;
  const pay = await json(await shop().paymentsPost(req("POST", "/api/payments", { as, body: { orderId: o.id }, headers: { "idempotency-key": "pay-smtp-00001" } })));
  const providerPaymentId = new URL(pay.redirectUrl).searchParams.get("payment")!;
  assert.equal((await shop().devFakePayment(req("POST", "/api/dev/fake-payment", { body: { providerPaymentId, outcome: "paid" } }))).status, 200);
  return { orderId: o.id as string, orderNumber: o.orderNumber as string, email };
}
const queueWelcome = (orderId: string) => admin().welcomeEmailPost(req("POST", `/api/admin/orders/${orderId}/welcome-email`, { body: { confirm: true, reason: "Reviewed the order" } }), ctxp({ id: orderId }));
const welcomeRow = (orderId: string) => t.db.emailOutbox.findFirstOrThrow({ where: { orderId, template: "welcome" } });
const retry = (id: string) => admin().emailRetryPost(req("POST", `/api/admin/email-outbox/${id}/retry`, { body: { confirm: true, reason: "Provider fixed" } }), ctxp({ id }));

test("DELIVERY: the welcome email queued by staff reaches the sink through the real worker and SMTP transport, once, with the right envelope, headers and body", async () => {
  const s = await sink();
  const o = await paidOrder();
  const res = await queueWelcome(o.orderId);
  assert.equal(res.status, 200, JSON.stringify(await json(res)));
  assert.equal((await welcomeRow(o.orderId)).status, "pending", "queued, not yet sent: the API does not send synchronously");
  assert.equal(s.messages.length, 0);

  const run = await runWorker(s);
  assert.equal(run.status, "succeeded");
  assert.equal(s.messages.length, 3, "the payment receipt, the team notification and the welcome email");
  const row = await welcomeRow(o.orderId);
  const msg = s.messages.find((m) => header(m.raw, "Message-ID") === `<${row.id}@example.test>`)!;
  assert.ok(msg, "the welcome email arrived, identified by its outbox id");
  assert.deepEqual(msg.rcptTo, [o.email], "envelope recipient is the buyer");
  assert.equal(msg.mailFrom, "no-reply@example.test", "envelope sender is the configured sender");
  assert.match(header(msg.raw, "From")!, /Tresbizz <no-reply@example\.test>/);
  assert.equal(header(msg.raw, "To"), o.email);
  assert.ok(header(msg.raw, "Subject"), "has a subject");
  const text = bodyText(msg.raw);
  assert.ok(text.includes(o.orderNumber), "names the order");
  assert.doesNotMatch(text, /licen[cs]e key:|[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}/i, "the welcome email carries no key");

  assert.deepEqual([row.status, row.attempts], ["sent", 1]);
  assert.ok(row.sentAt && row.providerMessageId === `<${row.id}@example.test>`, "the provider message id and the send time are recorded");

  // running the worker again, or asking for the welcome email again, sends nothing more
  await runWorker(s, at(10 * 60_000));
  const again = await queueWelcome(o.orderId);
  assert.equal((await json(again)).data.already, true);
  await runWorker(s, at(20 * 60_000));
  assert.equal(s.messages.length, 3, "exactly one welcome email, one receipt and one team notification were ever delivered");
  assert.equal(await t.db.licenceAssignment.count(), 0, "sending the welcome email assigned nothing");
});

test("TRANSIENT FAILURE: a 451 is retried after the backoff (not before), the message is not lost or duplicated, and it is delivered when the provider recovers", async () => {
  const s = await sink("tempfail");
  const o = await paidOrder();
  await queueWelcome(o.orderId);

  const first = await runWorker(s);
  assert.equal(first.status, "succeeded");
  let row = await welcomeRow(o.orderId);
  assert.deepEqual([row.status, row.attempts], ["pending", 1]);
  assert.match(row.lastError ?? "", /451|temporar|try again/i, "the provider's reply is recorded");
  assert.equal(row.nextAttemptAt.getTime(), NOW.getTime() + backoffMs(1), "retry is scheduled by the exponential backoff");
  assert.equal(s.messages.length, 0);

  const connectionsBefore = s.connections;
  await runWorker(s, at(backoffMs(1) - 1_000)); // before it is due
  assert.equal(s.connections, connectionsBefore, "not attempted before the backoff has passed");
  assert.equal((await welcomeRow(o.orderId)).attempts, 1);

  s.mode = "accept"; // the provider recovers
  await runWorker(s, at(backoffMs(1) + 1_000));
  row = await welcomeRow(o.orderId);
  assert.deepEqual([row.status, row.attempts], ["sent", 2]);
  assert.equal(s.messages.filter((m) => header(m.raw, "Message-ID") === `<${row.id}@example.test>`).length, 1, "delivered exactly once");
});

test("PERMANENT FAILURE: a 550 retries up to the limit, then the message is dead with an exception raised; nothing is delivered; an administrator can send it again", async () => {
  const s = await sink("reject");
  const o = await paidOrder();
  await queueWelcome(o.orderId);
  const id = (await welcomeRow(o.orderId)).id;

  let when = 0;
  for (let i = 1; i <= MAX_ATTEMPTS; i++) {
    when += 7 * 3_600_000; // beyond the longest backoff (6 h), so every run is due
    await runWorker(s, at(when));
    const r = await welcomeRow(o.orderId);
    assert.equal(r.attempts, i);
    assert.equal(r.status, i < MAX_ATTEMPTS ? "pending" : "dead", `attempt ${i}`);
  }
  assert.equal(s.messages.length, 0, "a refused recipient was never delivered to");
  const dead = await welcomeRow(o.orderId);
  assert.match(dead.lastError ?? "", /550|no such mailbox/i);
  // every dead email raises its own exception: the receipt and the team notification of the same order died too (the sink refuses every recipient)
  const exFor = async (outboxId: string, status?: "open") => (await t.db.opsException.findMany({ where: { type: "email_dead", ...(status ? { status } : {}) } })).filter((e) => (e.detail as { outboxId?: string } | null)?.outboxId === outboxId);
  const all = await t.db.opsException.findMany({ where: { type: "email_dead" } });
  assert.equal(all.length, 3, "one exception each for the receipt, the team notification and the welcome email");
  assert.equal((await exFor(id, "open")).length, 1, "the welcome email has one open exception for a person to act on");
  assert.ok(!JSON.stringify(all).includes(o.email), "no exception contains the recipient's address");

  const attemptsAtDeath = dead.attempts;
  await runWorker(s, at(when + 30 * 3_600_000));
  assert.equal((await welcomeRow(o.orderId)).attempts, attemptsAtDeath, "a dead message is not tried again by the worker");

  // administrator sends it again, but the provider still refuses: it dies at once (one attempt), with a NEW exception
  const sentAgain = await retry(id);
  assert.equal(sentAgain.status, 200, JSON.stringify(await json(sentAgain)));
  assert.equal((await welcomeRow(o.orderId)).status, "pending");
  assert.equal((await exFor(id, "open")).length, 0, "the welcome email's exception was closed by the retry");
  await runWorker(s, at(when + 40 * 3_600_000));
  assert.equal((await welcomeRow(o.orderId)).status, "dead");
  assert.equal((await exFor(id, "open")).length, 1, "a new exception for the new death");
  assert.equal((await exFor(id)).length, 2, "the first (resolved) and the new one are both on record");

  // the mailbox problem is fixed; the administrator sends it again; it is delivered
  s.mode = "accept";
  assert.equal((await retry(id)).status, 200);
  await runWorker(s, at(when + 50 * 3_600_000));
  const done = await welcomeRow(o.orderId);
  assert.equal(done.status, "sent");
  assert.equal(s.messages.filter((m) => header(m.raw, "Message-ID") === `<${id}@example.test>`).length, 1);
  assert.equal((await retry(id)).status, 409, "a sent email cannot be sent again from the dead-letter control");
  assert.equal((await t.db.adminAuditLog.findMany({ where: { action: "email.retry" } })).length, 2, "both re-sends are audited");
});

test("PROVIDER DOWN: a dropped connection and a closed port both leave the message pending for retry, never marked sent", async () => {
  const dropping = await sink("drop");
  const o = await paidOrder();
  await queueWelcome(o.orderId);
  await runWorker(dropping);
  let row = await welcomeRow(o.orderId);
  assert.deepEqual([row.status, row.attempts], ["pending", 1]);
  assert.ok(row.lastError, "the failure is recorded");
  assert.equal(dropping.messages.length, 0);

  const closed = await startSmtpSink();
  const dead = { url: closed.url };
  await closed.close(); // nothing listens on this port any more
  await runWorker(dead, at(2 * 60_000));
  row = await welcomeRow(o.orderId);
  assert.deepEqual([row.status, row.attempts], ["pending", 2], "connection refused is a retry, not a success and not a loss");
  assert.equal(row.sentAt, null);

  dropping.mode = "accept"; // the provider is healthy again
  await runWorker(dropping, at(60 * 60_000));
  assert.equal((await welcomeRow(o.orderId)).status, "sent");
});

test("A TRANSPORT THAT DOES NOT DELIVER (SMTP not configured) claims nothing: no attempt is counted and nothing is marked failed", async () => {
  const o = await paidOrder();
  await queueWelcome(o.orderId);
  const { unconfiguredTransport } = await import("./transport");
  const ctx: JobContext = { db: t.db, now: () => NOW, mail: unconfiguredTransport, payments: unconfiguredPaymentProvider, env: ENABLED_ENV };
  await runJob(jobNamed("sendEmails")!, "manual", ctx);
  const r = await welcomeRow(o.orderId);
  assert.deepEqual([r.status, r.attempts, r.lastError], ["pending", 0, null]);
});

test("ORDER NOTIFICATIONS RETRY: when SMTP is down at payment time the team and customer emails wait, are retried after the backoff, and each is delivered exactly once on recovery", async () => {
  const s = await sink("tempfail");
  const o = await paidOrder();
  const rows = () => t.db.emailOutbox.findMany({ where: { orderId: o.orderId, template: { in: ["team_new_order", "payment_received"] } }, orderBy: { template: "asc" } });
  assert.equal((await rows()).length, 2, "both were queued by the verified payment, whatever the provider does");

  await runWorker(s);
  for (const r of await rows()) assert.deepEqual([r.status, r.attempts], ["pending", 1], r.template);
  assert.equal(s.messages.length, 0);

  s.mode = "accept";
  await runWorker(s, at(backoffMs(1) + 1_000));
  await runWorker(s, at(backoffMs(1) + 2_000)); // a repeated run must not send them again
  for (const r of await rows()) {
    assert.deepEqual([r.status, r.attempts], ["sent", 2], r.template);
    assert.equal(s.messages.filter((m) => header(m.raw, "Message-ID") === `<${r.id}@example.test>`).length, 1, `${r.template} delivered exactly once`);
  }
  const team = (await rows()).find((r) => r.template === "team_new_order")!;
  assert.equal(team.toEmail, "sales@tresbizztech.com");
});

// K2 concurrency and load test (roadmap T5). NOT part of `npm run test:integration` (it is slow and measures, rather than only asserts).
//
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --import ./scripts/register-alias.mjs src/server/load/k2.load.ts
//
// Isolated infrastructure only: a fresh embedded PostgreSQL (or a new database on TEST_DATABASE_URL) created by the test harness, the real
// migrations, the real request handlers called in-process, the development fake payment provider and synthetic keys. No network, no Stripe,
// no email provider, no real data. What it does NOT measure: HTTP, TLS and serverless cold starts (handlers are called in-process).
//
// Every scenario records counts, latencies and errors, then checks the invariants (repositories/integrity.ts). The process exits 1 when any
// correctness expectation fails; timings are reported, not asserted (no thresholds have been agreed).

import { performance } from "node:perf_hooks";
import { buildAdminApi } from "../admin/api";
import { createFakePaymentProvider } from "../commerce/providers/fake";
import { jobNamed, runJob, type JobContext } from "../jobs/index";
import { setLogSink } from "../logger";
import { MemoryMailTransport, type MailTransport } from "../mail/transport";
import { findIntegrityViolations } from "../repositories/integrity";
import { buildHandlers } from "../services/handlers";
import { ADDRESS, CONSENT, createCustomer, createVariant, ENABLED_ENV, SITE, testDeps } from "../testing/fixtures";
import { clientWithPool, type PrismaClient } from "../testing/pools";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";

const fake = createFakePaymentProvider({ webhookSecret: ENABLED_ENV.PAYMENT_WEBHOOK_SECRET });
const failures: string[] = [];
const expect = (ok: boolean, what: string) => {
  if (!ok) failures.push(what);
  console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`);
};

type Sample = { ms: number; status: number; code?: string };
function stats(samples: Sample[]) {
  const ms = samples.map((s) => s.ms).sort((a, b) => a - b);
  const q = (p: number) => (ms.length ? ms[Math.min(ms.length - 1, Math.floor((p / 100) * ms.length))] : 0);
  const byStatus: Record<string, number> = {};
  for (const s of samples) {
    const k = `${s.status}${s.code ? ` ${s.code}` : ""}`;
    byStatus[k] = (byStatus[k] ?? 0) + 1;
  }
  return { n: samples.length, p50: Math.round(q(50)), p95: Math.round(q(95)), p99: Math.round(q(99)), max: Math.round(ms[ms.length - 1] ?? 0), byStatus };
}
async function timed(fn: () => Promise<Response>): Promise<Sample & { body: Record<string, unknown> | null }> {
  const t0 = performance.now();
  let res: Response;
  try {
    res = await fn();
  } catch (e) {
    return { ms: performance.now() - t0, status: 0, code: e instanceof Error ? e.name : "throw", body: null };
  }
  const ms = performance.now() - t0;
  let body: Record<string, unknown> | null = null;
  try {
    body = (await res.clone().json()) as Record<string, unknown>;
  } catch {
    /* no json */
  }
  const code = (body?.error as { code?: string } | undefined)?.code;
  return { ms, status: res.status, ...(code ? { code } : {}), body };
}

const ctx = (params: Record<string, string>) => ({ params: Promise.resolve(params) });
function req(method: string, path: string, o: { body?: unknown; as?: string; headers?: Record<string, string>; ip?: string } = {}): Request {
  const headers: Record<string, string> = { origin: SITE, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.as ? { "x-test-session": o.as } : {}), ...(o.ip ? { "x-forwarded-for": o.ip } : {}), ...o.headers };
  return new Request(`${SITE}${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
}
const ipOf = (n: number) => `198.51.${Math.floor(n / 250)}.${(n % 250) + 1}`;

async function invariants(t: TestDatabase, db: PrismaClient, label: string) {
  const v = await findIntegrityViolations(db);
  expect(v.length === 0, `${label}: no integrity violation${v.length ? ` (${v.map((x) => `${x.check.key}=${x.ids.length}`).join(", ")})` : ""}`);
  void t;
}

/** Peak ACTIVE connections (executing a statement) on this test's database while `fn` runs (sampled every 25 ms through a separate admin connection). */
async function withConnectionPeak<T>(t: TestDatabase, fn: () => Promise<T>): Promise<{ result: T; peak: number }> {
  let peak = 0;
  let on = true;
  const poll = (async () => {
    while (on) {
      const { rows } = await t.sql(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND state = 'active'`);
      peak = Math.max(peak, rows[0].n); // connections executing a statement right now (idle pooled ones are not counted)
      await new Promise((r) => setTimeout(r, 25));
    }
  })();
  try {
    const result = await fn();
    return { result, peak };
  } finally {
    on = false;
    await poll;
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------

interface Buyer {
  id: string;
  as: string;
  ip: string;
}

async function setup(t: TestDatabase, db: PrismaClient, opts: { sku: string; keys: number; buyers: number; priceCents?: number }) {
  await createVariant(t.db, { key: opts.sku.toLowerCase(), sku: opts.sku, ...(opts.priceCents ? { priceCents: opts.priceCents } : {}) });
  const admin = buildAdminApi(testDeps(db, { session: { kind: "admin", id: "load-admin", role: "super_admin" } }) as never);
  const keys = Array.from({ length: opts.keys }, (_, i) => `${opts.sku},LOADTEST-${opts.sku}-${String(i).padStart(5, "0")}-SYNTH,`);
  const res = await admin.licenceImport(req("POST", "/api/admin/licences/import", { body: { mode: "commit", format: "csv", content: ["product,license_key,region", ...keys].join("\n") } }));
  if (res.status !== 201) throw new Error(`key import failed: ${res.status} ${await res.text()}`);
  const buyers: Buyer[] = [];
  for (let i = 0; i < opts.buyers; i++) {
    const id = await createCustomer(t.db, `load-${opts.sku.toLowerCase()}-${i}@example.test`);
    buyers.push({ id, as: `customer:${id}`, ip: ipOf(i) });
  }
  return { publicId: `test-${opts.sku.toLowerCase()}`, buyers };
}

/** Cart + add + order for one buyer. Returns the order id or the refusal. */
async function checkout(db: PrismaClient, b: Buyer, publicId: string, key: string, samples: { cart: Sample[]; order: Sample[] }) {
  const shop = buildHandlers(testDeps(db));
  await shop.cartCreate(req("POST", "/api/cart", { as: b.as, ip: b.ip, body: {} }));
  const add = await timed(() => shop.cartItemsPost(req("POST", "/api/cart/items", { as: b.as, ip: b.ip, body: { variantId: publicId, quantity: 1 } })));
  samples.cart.push(add);
  if (add.status !== 200 && add.status !== 201) return { ok: false as const, stage: "cart", code: add.code ?? String(add.status) };
  const order = await timed(() => shop.ordersPost(req("POST", "/api/orders", { as: b.as, ip: b.ip, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: { "idempotency-key": key } })));
  samples.order.push(order);
  if (order.status !== 201) return { ok: false as const, stage: "order", code: order.code ?? String(order.status) };
  return { ok: true as const, orderId: (order.body!.order as { id: string }).id };
}

async function payAndConfirm(db: PrismaClient, b: Buyer, orderId: string, samples: { pay: Sample[]; webhook: Sample[] }, deliveries = 1) {
  const shop = buildHandlers(testDeps(db));
  const pay = await timed(() => shop.paymentsPost(req("POST", "/api/payments", { as: b.as, ip: b.ip, body: { orderId }, headers: { "idempotency-key": `pay-${orderId}` } })));
  samples.pay.push(pay);
  if (pay.status !== 201) return pay.code ?? String(pay.status);
  const p = await db.payment.findFirstOrThrow({ where: { orderId } });
  const signed = fake.signEvent({ id: `evt-paid-${p.id}`, type: "payment.paid", providerPaymentId: p.providerPaymentId!, amountCents: p.amountCents, currency: p.currency });
  const hooks = await Promise.all(
    Array.from({ length: deliveries }, () => timed(() => shop.webhook(new Request(`${SITE}/api/payments/webhook/fake`, { method: "POST", headers: signed.headers, body: signed.rawBody }), ctx({ provider: "fake" })))),
  );
  samples.webhook.push(...hooks);
  return hooks.map((h) => (h.body?.outcome as string) ?? h.code ?? String(h.status));
}

// ---------------------------------------------------------------------------------------------------------------------------------

async function scenarioRace(t: TestDatabase, db: PrismaClient, label: string, sku: string, buyersN = 200, keysN = 50) {
  console.log(`\n[${label}] ${buyersN} buyers, ${keysN} keys, everybody checks out at the same moment, then everybody who got an order pays`);
  const { publicId, buyers } = await setup(t, db, { sku, keys: keysN, buyers: buyersN });
  const s = { cart: [] as Sample[], order: [] as Sample[], pay: [] as Sample[], webhook: [] as Sample[] };
  const t0 = performance.now();
  const { result: outcomes, peak } = await withConnectionPeak(t, () => Promise.all(buyers.map((b, i) => checkout(db, b, publicId, `${sku}-order-${i}-key`, s))));
  const tCheckout = performance.now() - t0;
  const won = outcomes.map((o, i) => ({ o, b: buyers[i] })).filter((x) => x.o.ok) as { o: { ok: true; orderId: string }; b: Buyer }[];
  const refusals: Record<string, number> = {};
  for (const o of outcomes) if (!o.ok) refusals[`${o.stage}:${o.code}`] = (refusals[`${o.stage}:${o.code}`] ?? 0) + 1;
  const t1 = performance.now();
  const { peak: peak2 } = await withConnectionPeak(t, () => Promise.all(won.map((w) => payAndConfirm(db, w.b, w.o.orderId, s))));
  const tPay = performance.now() - t1;
  const fulfilled = await db.order.count({ where: { fulfilmentStatus: "fulfilled", items: { some: { variant: { sku } } } } });
  const assigned = await db.licenceInventory.count({ where: { status: "assigned", variant: { sku } } });
  const distinctOwners = (await db.licenceInventory.findMany({ where: { status: "assigned", variant: { sku } }, select: { reservedForOrderItemId: true } })).map((r) => r.reservedForOrderItemId);
  const unaccounted = outcomes.filter((o) => !o.ok && !["insufficient_stock", "out_of_stock", "item_unavailable", "unavailable", "409", "422", "stock_unavailable", "not_orderable", "quantity_unavailable"].some((c) => o.code.includes(c)));
  console.log(`  checkout wall ${Math.round(tCheckout)} ms, peak connections ${peak}; pay+confirm wall ${Math.round(tPay)} ms, peak connections ${peak2}`);
  console.log(`  add-to-cart ${JSON.stringify(stats(s.cart))}`);
  console.log(`  order       ${JSON.stringify(stats(s.order))}`);
  console.log(`  payment     ${JSON.stringify(stats(s.pay))}`);
  console.log(`  webhook     ${JSON.stringify(stats(s.webhook))}`);
  console.log(`  refusals    ${JSON.stringify(refusals)}`);
  expect(won.length === keysN, `${label}: exactly ${keysN} orders were accepted (got ${won.length})`);
  expect(fulfilled === keysN && assigned === keysN, `${label}: ${keysN} orders fulfilled with ${keysN} keys assigned (fulfilled ${fulfilled}, assigned ${assigned})`);
  expect(new Set(distinctOwners).size === assigned, `${label}: no key assigned to two order lines`);
  expect(outcomes.length - won.length === buyersN - keysN, `${label}: the other ${buyersN - keysN} were refused (${outcomes.length - won.length})`);
  expect(unaccounted.length === 0, `${label}: every refusal is a stock refusal, none is an error${unaccounted.length ? ` (${JSON.stringify(unaccounted.slice(0, 3))})` : ""}`);
  expect(!s.order.concat(s.cart, s.pay, s.webhook).some((x) => x.status >= 500 || x.status === 0), `${label}: no 5xx or thrown request`);
  await invariants(t, db, label);
  return { buyers: buyersN, keys: keysN, tCheckout: Math.round(tCheckout), tPay: Math.round(tPay), checkoutsPerSecond: +((buyersN / tCheckout) * 1000).toFixed(1), cart: stats(s.cart), order: stats(s.order), pay: stats(s.pay), webhook: stats(s.webhook), refusals, peak: Math.max(peak, peak2) };
}

async function scenarioDuplicates(t: TestDatabase, db: PrismaClient) {
  console.log("\n[B] duplicate purchase prevention: 20 buyers each send the SAME order request 5 times at once, then the same payment start 5 times");
  const { publicId, buyers } = await setup(t, db, { sku: "LOADDUP", keys: 40, buyers: 20 });
  const shop = buildHandlers(testDeps(db));
  for (const b of buyers) {
    await shop.cartCreate(req("POST", "/api/cart", { as: b.as, ip: b.ip, body: {} }));
    await shop.cartItemsPost(req("POST", "/api/cart/items", { as: b.as, ip: b.ip, body: { variantId: publicId, quantity: 1 } }));
  }
  const samples: Sample[] = [];
  await Promise.all(buyers.flatMap((b, i) => Array.from({ length: 5 }, async () => samples.push(await timed(() => buildHandlers(testDeps(db)).ordersPost(req("POST", "/api/orders", { as: b.as, ip: b.ip, body: { billingAddress: ADDRESS, consent: CONSENT }, headers: { "idempotency-key": `dup-order-${i}-key` } })))))));
  const orders = await db.order.findMany({ where: { customerId: { in: buyers.map((b) => b.id) } }, select: { id: true, customerId: true } });
  console.log(`  order x5    ${JSON.stringify(stats(samples))}`);
  expect(orders.length === 20 && new Set(orders.map((o) => o.customerId)).size === 20, `B: exactly one order per buyer (${orders.length} orders)`);
  const paySamples: Sample[] = [];
  await Promise.all(orders.flatMap((o) => Array.from({ length: 5 }, async () => {
    const b = buyers.find((x) => x.id === o.customerId)!;
    paySamples.push(await timed(() => buildHandlers(testDeps(db)).paymentsPost(req("POST", "/api/payments", { as: b.as, ip: b.ip, body: { orderId: o.id }, headers: { "idempotency-key": `dup-pay-${o.id}` } }))));
  })));
  const payments = await db.payment.count({ where: { orderId: { in: orders.map((o) => o.id) } } });
  console.log(`  payment x5  ${JSON.stringify(stats(paySamples))}`);
  expect(payments === 20, `B: exactly one payment per order (${payments})`);
  expect(!samples.concat(paySamples).some((x) => x.status >= 500 || x.status === 0), "B: no 5xx or thrown request");
  const held = await db.licenceInventory.count({ where: { status: "reserved", variant: { sku: "LOADDUP" } } });
  expect(held === 20, `B: one key held per order, not per request (${held})`);
  await invariants(t, db, "B");
  return { orders: stats(samples), pay: stats(paySamples) };
}

async function scenarioWebhooks(t: TestDatabase, db: PrismaClient) {
  console.log("\n[C] concurrent webhook processing: 40 paid orders, each paid event delivered 3 times at once");
  const { publicId, buyers } = await setup(t, db, { sku: "LOADHOOK", keys: 40, buyers: 40 });
  const s = { cart: [] as Sample[], order: [] as Sample[], pay: [] as Sample[], webhook: [] as Sample[] };
  const orders = await Promise.all(buyers.map((b, i) => checkout(db, b, publicId, `hook-order-${i}-key`, s)));
  const outcomes = await Promise.all(orders.map((o, i) => (o.ok ? payAndConfirm(db, buyers[i], o.orderId, s, 3) : Promise.resolve(["no order"]))));
  const flat = (outcomes as string[][]).flat();
  const tally: Record<string, number> = {};
  for (const o of flat) tally[o] = (tally[o] ?? 0) + 1;
  console.log(`  webhook     ${JSON.stringify(stats(s.webhook))}  outcomes ${JSON.stringify(tally)}`);
  expect(tally.applied === 40 && tally.duplicate === 80, `C: each event applied once, the other two deliveries reported as duplicates (${JSON.stringify(tally)})`);
  const fulfilled = await db.order.count({ where: { fulfilmentStatus: "fulfilled", items: { some: { variant: { sku: "LOADHOOK" } } } } });
  const invoices = await db.invoice.count({ where: { order: { items: { some: { variant: { sku: "LOADHOOK" } } } } } });
  const mails = await db.emailOutbox.count({ where: { template: "licence_ready", orderId: { in: orders.filter((o) => o.ok).map((o) => (o as { orderId: string }).orderId) } } });
  expect(fulfilled === 40 && invoices === 40 && mails === 40, `C: 40 fulfilled, 40 invoices, 40 'licence ready' emails (got ${fulfilled}, ${invoices}, ${mails})`);
  await invariants(t, db, "C");
  return { webhook: stats(s.webhook) };
}

async function scenarioRefunds(t: TestDatabase, db: PrismaClient) {
  console.log("\n[D] refund concurrency: 20 paid orders, three administrators each request a FULL refund of the same payment at once");
  const { publicId, buyers } = await setup(t, db, { sku: "LOADREF", keys: 20, buyers: 20 });
  const s = { cart: [] as Sample[], order: [] as Sample[], pay: [] as Sample[], webhook: [] as Sample[] };
  const orders = await Promise.all(buyers.map((b, i) => checkout(db, b, publicId, `ref-order-${i}-key`, s)));
  await Promise.all(orders.map((o, i) => (o.ok ? payAndConfirm(db, buyers[i], o.orderId, s) : null)));
  const payments = await db.payment.findMany({ where: { order: { items: { some: { variant: { sku: "LOADREF" } } } } } });
  const admin = buildAdminApi(testDeps(db, { session: { kind: "admin", id: "load-admin", role: "super_admin" }, env: { ...ENABLED_ENV, RATE_LIMITS: JSON.stringify({ adminRefund: { limit: 1000, windowSec: 600 } }) } }) as never);
  const samples: Sample[] = [];
  await Promise.all(payments.flatMap((p) => [1, 2, 3].map(async (n) => samples.push(await timed(() => admin.refundPost(req("POST", `/api/admin/payments/${p.id}/refunds`, { body: { confirm: true, reason: "Load test", amountCents: p.amountCents }, headers: { "idempotency-key": `load-refund-${p.id}-${n}` } }), ctx({ id: p.id })))))));
  console.log(`  refund x3   ${JSON.stringify(stats(samples))}`);
  let over = 0;
  for (const p of payments) {
    const committed = (await db.refund.findMany({ where: { paymentId: p.id, status: { in: ["requested", "processing", "succeeded"] } } })).reduce((n, r) => n + r.amountCents, 0);
    if (committed > p.amountCents) over++;
  }
  const accepted = samples.filter((x) => x.status === 201).length;
  expect(accepted === 20, `D: exactly one refund accepted per payment (${accepted} of 60 requests)`);
  expect(over === 0, `D: no payment has more refunded or in flight than was paid (${over} over)`);
  expect(!samples.some((x) => x.status >= 500 || x.status === 0), "D: no 5xx or thrown request");
  await invariants(t, db, "D");
  return { refund: stats(samples) };
}

async function scenarioEmail(t: TestDatabase, db: PrismaClient) {
  console.log("\n[E] email delivery and recovery: the queued messages are sent by TWO concurrent senders through a provider failing 30% of attempts");
  const pending = await db.emailOutbox.count({ where: { status: "pending" } });
  let calls = 0;
  const delivered = new Map<string, number>();
  const flaky: MailTransport = {
    delivers: true,
    send: async (m) => {
      calls++;
      if (calls % 10 < 3) throw new Error("simulated provider failure");
      delivered.set(m.messageKey, (delivered.get(m.messageKey) ?? 0) + 1);
      return { providerMessageId: `load-${m.messageKey}` };
    },
  };
  // the handlers ran on the fixtures' clock, so start from the latest due time in the queue, not from the wall clock
  const latest = await db.emailOutbox.aggregate({ _max: { nextAttemptAt: true } });
  let now = Math.max(Date.now(), latest._max.nextAttemptAt?.getTime() ?? 0);
  const jobCtx = (): JobContext => ({ db, now: () => new Date(now), mail: flaky, payments: fake, env: ENABLED_ENV });
  const job = jobNamed("sendEmails")!;
  let rounds = 0;
  const t0 = performance.now();
  // two schedulers fire at once; the overlap guard lets one run, the claim (SKIP LOCKED) would keep them apart anyway
  for (; rounds < 40 && (await db.emailOutbox.count({ where: { status: { in: ["pending", "sending"] } } })) > 0; rounds++) {
    const [a, b] = await Promise.all([runJob(job, "schedule", jobCtx()), runJob(job, "schedule", jobCtx())]);
    if (a.status === "failed" || b.status === "failed") failures.push(`E: a sender run failed: ${JSON.stringify([a, b])}`);
    now += 10 * 60_000; // past every backoff
  }
  const ms = performance.now() - t0;
  const sent = await db.emailOutbox.count({ where: { status: "sent" } });
  const dead = await db.emailOutbox.count({ where: { status: "dead" } });
  const dupes = [...delivered.values()].filter((n) => n > 1).length;
  console.log(`  ${pending} queued, ${calls} provider calls, ${rounds} rounds, ${Math.round(ms)} ms; sent ${sent}, dead ${dead}, delivered twice ${dupes}`);
  expect(sent === pending && dead === 0, `E: every queued message was sent despite the failures (${sent}/${pending})`);
  expect(dupes === 0, `E: no message was delivered twice (${dupes})`);
  return { pending, calls, rounds, ms: Math.round(ms) };
}

async function scenarioRateLimit(t: TestDatabase, db: PrismaClient) {
  console.log("\n[F] rate limiting under concurrency: one customer fires 40 licence reveals at the same instant (limit 30 per 10 minutes)");
  const { publicId, buyers } = await setup(t, db, { sku: "LOADRL", keys: 1, buyers: 1 });
  const s = { cart: [] as Sample[], order: [] as Sample[], pay: [] as Sample[], webhook: [] as Sample[] };
  const o = await checkout(db, buyers[0], publicId, "rl-order-key-0001", s);
  if (!o.ok) throw new Error("F: setup order failed");
  await payAndConfirm(db, buyers[0], o.orderId, s);
  const a = await db.licenceAssignment.findFirstOrThrow({ where: { orderItem: { orderId: o.orderId } } });
  const shop = buildHandlers(testDeps(db));
  const samples = await Promise.all(Array.from({ length: 40 }, () => timed(() => shop.licenceReveal(req("POST", `/api/orders/${o.orderId}/licences/${a.id}/reveal`, { as: buyers[0].as, ip: buyers[0].ip, body: {} }), ctx({ id: o.orderId, assignmentId: a.id })))));
  const st = stats(samples);
  console.log(`  reveal x40  ${JSON.stringify(st)}`);
  expect(samples.filter((x) => x.status === 200).length === 30 && samples.filter((x) => x.status === 429).length === 10, `F: exactly 30 allowed and 10 refused (${JSON.stringify(st.byStatus)})`);
  const logged = await db.licenceAccessLog.count({ where: { customerId: buyers[0].id, action: "reveal" } });
  expect(logged === 30, `F: every allowed reveal is logged, refused ones reveal nothing (${logged})`);
  return { reveal: st };
}

async function scenarioJobs(t: TestDatabase, db: PrismaClient) {
  console.log("\n[G] scheduled jobs: every job triggered 5 times at once (as overlapping schedulers would)");
  const out: Record<string, Record<string, number>> = {};
  for (const name of ["sendEmails", "releaseExpiredReservations", "settleStalePayments", "checkIntegrity"]) {
    const runs = await Promise.all(Array.from({ length: 5 }, () => runJob(jobNamed(name)!, "schedule", { db, now: () => new Date(), mail: new MemoryMailTransport(), payments: fake, env: ENABLED_ENV })));
    const tally: Record<string, number> = {};
    for (const r of runs) tally[r.status] = (tally[r.status] ?? 0) + 1;
    out[name] = tally;
    expect((tally.succeeded ?? 0) >= 1 && !tally.failed, `G: ${name}: at least one run succeeded, none failed, the rest skipped by the overlap guard (${JSON.stringify(tally)})`);
  }
  const running = await db.jobRun.count({ where: { status: "running" } });
  expect(running === 0, `G: no job run left 'running' (${running})`);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------------------

async function main() {
  setLogSink(() => undefined);
  console.log(`K2 load test, ${new Date().toISOString()}, Node ${process.version}, ${process.platform}`);
  const t = await startTestDatabase();
  const pg = await t.sql(`SELECT version() AS v, current_setting('max_connections') AS mc`);
  console.log(`PostgreSQL: ${String(pg.rows[0].v).split(",")[0]}, max_connections ${pg.rows[0].mc}`);
  await t.db.adminUser.create({ data: { id: "load-admin", email: "load@example.test", name: "Load", role: "super_admin", status: "active", passwordHash: "x" } });
  const pool = (max: number) => clientWithPool(t.url, max);
  const results: Record<string, unknown> = {};
  const db10 = pool(10);
  const db3 = pool(3);
  // `--ladder=50,100,250,500,1000` runs only the concurrent-purchase race at each size (keys = a quarter of the buyers) at pool 10, and the largest size again
  // at pool 3. Added by the scalability workstream (LICENSEHUB_LOAD_TEST_RESULTS.md); the default run below is unchanged.
  const ladder = (process.argv.find((a) => a.startsWith("--ladder="))?.slice(9) ?? "").split(",").map(Number).filter((n) => n > 0);
  try {
    if (ladder.length) {
      for (const n of ladder) results[`ladder${n}_pool10`] = await scenarioRace(t, db10, `ladder ${n}, pool 10`, `LAD${n}P10`, n, Math.ceil(n / 4));
      const big = Math.max(...ladder);
      results[`ladder${big}_pool3`] = await scenarioRace(t, db3, `ladder ${big}, pool 3`, `LAD${big}P3`, big, Math.ceil(big / 4));
      await invariants(t, db10, "final");
    } else {
    results.A10= await scenarioRace(t, db10, "A, pool 10", "LOADA");
    results.A3 = await scenarioRace(t, db3, "H, pool 3 (Netlify default per instance)", "LOADH");
    results.B = await scenarioDuplicates(t, db10);
    results.C = await scenarioWebhooks(t, db10);
    results.D = await scenarioRefunds(t, db10);
    results.E = await scenarioEmail(t, db10);
    results.F = await scenarioRateLimit(t, db10);
    results.G = await scenarioJobs(t, db10);
    await invariants(t, db10, "final");
    }
  } catch (e) {
    failures.push(`aborted: ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`);
    console.error(e);
  } finally {
    await db10.$disconnect();
    await db3.$disconnect();
    await t.stop();
  }
  console.log(`\nRESULT ${failures.length === 0 ? "PASS" : "FAIL"}: ${failures.length} failed expectation(s)`);
  for (const f of failures) console.log(`  - ${f}`);
  console.log(`JSON ${JSON.stringify(results)}`);
  process.exit(failures.length ? 1 : 0);
}

void main();

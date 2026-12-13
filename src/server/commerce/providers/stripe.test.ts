// The Stripe adapter against a stubbed Stripe API (no network, no real keys). What is proven here: signatures are verified over the raw
// body with a replay window, events map to Tresbizz's vocabulary, irrelevant events are ignored, and every write is idempotent.
// A real Stripe test-mode run is still required before go-live (docs/PAYMENTS-STRIPE.md).

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { CHECKOUT_EXPIRY_MARGIN_S, PAYMENT_HOLD_MARGIN_MS } from "../config";
import { IgnoredWebhookEvent, PaymentProviderError, WebhookVerificationError, type ProviderEvent } from "../payment";
import { createStripeProvider, formEncode, MAX_SESSION_PAGES, verifyStripeSignature } from "./stripe";

const SECRET = "whsec_test_secret";
const NOW = new Date("2030-01-15T10:00:00Z");
const nowS = Math.floor(NOW.getTime() / 1000);
const sign = (body: string, t = nowS, secret = SECRET) => `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;

function stubFetch(responses: Record<string, unknown>) {
  const calls: { url: string; method: string; headers: Record<string, string>; body: string | undefined }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, method: init.method ?? "GET", headers: init.headers as Record<string, string>, body: init.body as string | undefined });
    const key = Object.keys(responses).find((k) => url.includes(k));
    return new Response(JSON.stringify(key ? responses[key] : { error: { code: "not_found" } }), { status: key ? 200 : 404 });
  }) as unknown as typeof fetch;
  return { f, calls };
}
const provider = (f: typeof fetch) => createStripeProvider({ secretKey: "sk_test_x", webhookSecret: SECRET, fetch: f, now: () => NOW });

test("form encoding uses Stripe's bracket notation", () => {
  assert.equal(decodeURIComponent(formEncode({ a: 1, b: { c: "x y" }, l: [{ q: 1 }] })), "a=1&b[c]=x y&l[0][q]=1");
});

test("signature: valid passes; wrong secret, tampered body, missing header and old timestamps fail", () => {
  const body = '{"id":"evt_1"}';
  verifyStripeSignature(body, sign(body), SECRET, nowS);
  assert.throws(() => verifyStripeSignature(body, sign(body, nowS, "whsec_other"), SECRET, nowS), WebhookVerificationError);
  assert.throws(() => verifyStripeSignature(`${body} `, sign(body), SECRET, nowS), WebhookVerificationError);
  assert.throws(() => verifyStripeSignature(body, undefined, SECRET, nowS), WebhookVerificationError);
  assert.throws(() => verifyStripeSignature(body, sign(body, nowS - 301), SECRET, nowS), /tolerance/);
  assert.throws(() => verifyStripeSignature(body, "t=abc,v1=00", SECRET, nowS), WebhookVerificationError);
});

test("createCheckout: hosted session for the server's amount, idempotency key forwarded, session id is the payment reference", async () => {
  const { f, calls } = stubFetch({ "/checkout/sessions": { id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" } });
  const out = await provider(f).createCheckout({ orderId: "o1", orderNumber: "LH-1", amountCents: 12_500, currency: "EUR", idempotencyKey: "pay-key-1", successUrl: "https://shop/return", cancelUrl: "https://shop/cancel" });
  assert.deepEqual(out, { providerPaymentId: "cs_test_1", redirectUrl: "https://checkout.stripe.com/c/pay/cs_test_1" });
  assert.equal(calls[0].headers["Idempotency-Key"], "pay-key-1");
  assert.equal(calls[0].headers.Authorization, "Bearer sk_test_x");
  const sent = new URLSearchParams(calls[0].body);
  assert.equal(sent.get("line_items[0][price_data][unit_amount]"), "12500");
  assert.equal(sent.get("line_items[0][price_data][currency]"), "eur");
  assert.equal(sent.get("mode"), "payment");
  // 30 minutes plus a margin: Stripe counts its 30-minute minimum from session creation, so exactly 30 minutes could be refused.
  assert.equal(Number(sent.get("expires_at")), nowS + 30 * 60 + CHECKOUT_EXPIRY_MARGIN_S);
  assert.ok(CHECKOUT_EXPIRY_MARGIN_S > 0 && CHECKOUT_EXPIRY_MARGIN_S * 1000 < PAYMENT_HOLD_MARGIN_MS, "the key hold still outlives the checkout page");
});

test("expireCheckout: closes an open session; a session no longer open is 'not_open'; no answer is an unknown outcome", async () => {
  const { f, calls } = stubFetch({ "/checkout/sessions/cs_open/expire": { id: "cs_open", status: "expired" } });
  assert.equal(await provider(f).expireCheckout!("cs_open"), "expired");
  assert.equal(calls[0].method, "POST");
  assert.match(calls[0].url, /\/v1\/checkout\/sessions\/cs_open\/expire$/);
  const closed = (async () => Response.json({ error: { code: "checkout_session_not_open" } }, { status: 400 })) as unknown as typeof fetch;
  assert.equal(await provider(closed).expireCheckout!("cs_done"), "not_open");
  const down = (async () => Response.json({}, { status: 503 })) as unknown as typeof fetch;
  await assert.rejects(provider(down).expireCheckout!("cs_x"), (e: unknown) => e instanceof PaymentProviderError && e.outcome === "unknown");
});

test("webhook events map to Tresbizz events; unrelated events are ignored, not errors", () => {
  const p = provider(stubFetch({}).f);
  const ev = (type: string, object: unknown) => {
    const rawBody = JSON.stringify({ id: `evt_${type}`, type, data: { object } });
    return p.verifyWebhook({ rawBody, headers: { "stripe-signature": sign(rawBody) } });
  };
  const session = { id: "cs_1", amount_total: 12_500, currency: "eur", payment_status: "paid", status: "complete" };
  assert.deepEqual(ev("checkout.session.completed", session), { id: "evt_checkout.session.completed", type: "payment.paid", providerPaymentId: "cs_1", amountCents: 12_500, currency: "EUR" });
  assert.equal(ev("checkout.session.completed", { ...session, payment_status: "unpaid" }).type, "payment.pending");
  assert.equal(ev("checkout.session.async_payment_succeeded", session).type, "payment.paid");
  assert.equal(ev("checkout.session.expired", { ...session, status: "expired" }).type, "payment.failed");
  const refund = { id: "re_1", amount: 5_000, currency: "eur", status: "succeeded", metadata: { checkout_session: "cs_1" } };
  assert.deepEqual(ev("refund.updated", refund), { id: "evt_refund.updated", type: "refund.succeeded", providerPaymentId: "cs_1", providerRefundId: "re_1", amountCents: 5_000, currency: "EUR" });
  assert.equal(ev("refund.failed", { ...refund, status: "failed", failure_reason: "expired_or_canceled_card" }).type, "refund.failed");
  assert.throws(() => ev("refund.updated", { ...refund, status: "pending" }), IgnoredWebhookEvent);
  // A refund made outside Tresbizz is no longer dropped: it becomes a NOTICE (the object id only) that the repository reads back from Stripe.
  assert.deepEqual(ev("refund.created", { ...refund, metadata: {} }), { id: "evt_refund.created", type: "refund.activity", objectId: "re_1", livemode: null, providerEventType: "refund.created" });
  assert.throws(() => ev("customer.created", {}), IgnoredWebhookEvent);
});

test("refund: finds the payment intent from the session, refunds the amount with the ledger's idempotency key", async () => {
  const { f, calls } = stubFetch({ "/checkout/sessions/cs_1": { id: "cs_1", payment_intent: "pi_1" }, "/refunds": { id: "re_1", status: "pending" } });
  const out = await provider(f).refundPayment({ providerPaymentId: "cs_1", amountCents: 5_000, idempotencyKey: "refund-abc" });
  assert.deepEqual(out, { providerRefundId: "re_1", status: "processing" });
  const post = calls.find((c) => c.method === "POST")!;
  assert.equal(post.headers["Idempotency-Key"], "refund-abc");
  const sent = new URLSearchParams(post.body);
  assert.deepEqual([sent.get("payment_intent"), sent.get("amount"), sent.get("metadata[checkout_session]"), sent.get("metadata[licensehub_refund_id]")], ["pi_1", "5000", "cs_1", "refund-abc"]);
});

test("refund retry: a refund Stripe already holds for this ledger id is returned, never created a second time", async () => {
  const calls: { method: string; url: string }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ method: init.method ?? "GET", url });
    if (url.includes("/checkout/sessions/cs_1")) return Response.json({ id: "cs_1", payment_intent: "pi_1" });
    if (url.includes("/refunds?payment_intent=pi_1")) return Response.json({ data: [
      { id: "re_other", status: "succeeded", metadata: { licensehub_refund_id: "someone-else" } },
      { id: "re_failed", status: "failed", metadata: { licensehub_refund_id: "refund-abc" } },
      { id: "re_mine", status: "succeeded", metadata: { licensehub_refund_id: "refund-abc" } },
    ] });
    return Response.json({ error: { code: "unexpected" } }, { status: 400 });
  }) as unknown as typeof fetch;
  const out = await provider(f).refundPayment({ providerPaymentId: "cs_1", amountCents: 5_000, idempotencyKey: "refund-abc" });
  assert.deepEqual(out, { providerRefundId: "re_mine", status: "succeeded" });
  assert.equal(calls.filter((c) => c.method === "POST").length, 0, "no new refund was created");
});

test("errors are classified by what is known: 4xx and 429 = Stripe did nothing; 5xx, timeout and network = outcome unknown", async () => {
  const answering = (status: number) => (async () => Response.json({ error: { code: status === 402 ? "card_declined" : "x" } }, { status })) as unknown as typeof fetch;
  const failure = async (f: typeof fetch, timeoutMs?: number) => {
    try {
      await createStripeProvider({ secretKey: "sk_test_x", webhookSecret: SECRET, fetch: f, now: () => NOW, timeoutMs }).refundPayment({ providerPaymentId: "cs_1", amountCents: 1, idempotencyKey: "k" });
    } catch (e) {
      assert.ok(e instanceof PaymentProviderError, String(e));
      return { outcome: e.outcome, reason: e.reason };
    }
    assert.fail("expected a failure");
  };
  assert.deepEqual(await failure(answering(400)), { outcome: "not_done", reason: "x" });
  assert.deepEqual(await failure(answering(402)), { outcome: "not_done", reason: "card_declined" });
  assert.deepEqual(await failure(answering(429)), { outcome: "not_done", reason: "rate_limited" });
  assert.deepEqual(await failure(answering(500)), { outcome: "unknown", reason: "provider_5xx" });
  assert.deepEqual(await failure(answering(503)), { outcome: "unknown", reason: "provider_5xx" });
  const hanging = ((_u: string, init: RequestInit) => new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(init.signal!.reason)))) as unknown as typeof fetch;
  assert.deepEqual(await failure(hanging, 30), { outcome: "unknown", reason: "timeout" });
  const unreachable = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
  assert.deepEqual(await failure(unreachable), { outcome: "unknown", reason: "network" });
});

test("retrievePayment reports paid, pending and expired sessions", async () => {
  const state = async (s: unknown) => provider(stubFetch({ "/checkout/sessions/cs_1": s }).f).retrievePayment("cs_1");
  assert.equal((await state({ id: "cs_1", status: "complete", payment_status: "paid", amount_total: 1, currency: "eur" })).status, "paid");
  assert.equal((await state({ id: "cs_1", status: "open", payment_status: "unpaid", amount_total: 1, currency: "eur" })).status, "pending");
  assert.equal((await state({ id: "cs_1", status: "expired", payment_status: "unpaid", amount_total: 1, currency: "eur" })).status, "failed");
});

test("checkout metadata comes back as the payment attempt claim; partial or missing metadata gives no claim", () => {
  const p = provider(stubFetch({}).f);
  const ev = (metadata: unknown) => {
    const rawBody = JSON.stringify({ id: "evt_m", type: "checkout.session.completed", data: { object: { id: "cs_1", amount_total: 100, currency: "eur", payment_status: "paid", status: "complete", metadata } } });
    return p.verifyWebhook({ rawBody, headers: { "stripe-signature": sign(rawBody) } }) as ProviderEvent;
  };
  assert.deepEqual(ev({ orderId: "o1", paymentId: "p1" }).paymentRef, { paymentId: "p1", orderId: "o1" });
  assert.equal(ev({ orderId: "o1" }).paymentRef, undefined);
  assert.equal(ev({ paymentId: "p1" }).paymentRef, undefined);
  assert.equal(ev({ orderId: 5, paymentId: {} }).paymentRef, undefined, "only strings are accepted");
  assert.equal(ev(undefined).paymentRef, undefined);
});

// ---------- refund / dispute notices and the authoritative lookup (stubbed Stripe API: NOT Stripe test-mode verification) ----------

function routed(handler: (url: string) => { status?: number; body?: unknown } | "hang") {
  const calls: string[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push(url.replace("https://api.stripe.com/v1", ""));
    const r = handler(url.replace("https://api.stripe.com/v1", ""));
    if (r === "hang") return new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => reject(Object.assign(new Error("timeout"), { name: "TimeoutError" }))));
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
  }) as unknown as typeof fetch;
  return { f, calls };
}

test("dispute events and refunds without Tresbizz metadata become notices that carry only the object id", () => {
  const p = provider(stubFetch({}).f);
  const ev = (type: string, object: unknown, extra: Record<string, unknown> = {}) => {
    const rawBody = JSON.stringify({ id: `evt_${type}`, type, data: { object }, ...extra });
    return p.verifyWebhook({ rawBody, headers: { "stripe-signature": sign(rawBody) } });
  };
  for (const t of ["created", "updated", "closed", "funds_withdrawn", "funds_reinstated"]) {
    assert.deepEqual(ev(`charge.dispute.${t}`, { id: "du_1", amount: 99999, status: "lost", payment_intent: "pi_FORGED" }, { livemode: false }), { id: `evt_charge.dispute.${t}`, type: "dispute.activity", objectId: "du_1", livemode: false, providerEventType: `charge.dispute.${t}` }, "nothing but the id is taken from the body");
  }
  assert.throws(() => ev("charge.dispute.created", { id: "du_1" }, { account: "acct_other" }), IgnoredWebhookEvent, "an event from a connected account is not ours");
  assert.throws(() => ev("charge.dispute.created", { id: "../../x" }), IgnoredWebhookEvent);
  assert.throws(() => ev("charge.dispute.created", {}), IgnoredWebhookEvent);
  // A refund that DOES carry Tresbizz's metadata still takes the ledger path.
  assert.equal((ev("refund.updated", { id: "re_9", amount: 1, currency: "eur", status: "succeeded", metadata: { checkout_session: "cs_1" } }) as ProviderEvent).type, "refund.succeeded");
  // and a pending, failed or cancelled refund without it is a notice too (its state is read back, never taken from the body)
  for (const status of ["pending", "failed", "canceled", "requires_action"]) assert.equal(ev("refund.created", { id: "re_9", status, metadata: null }).type, "refund.activity");
});

test("resolveActivity: a refund is read back, its payment intent traced to every checkout over every page, and only matching sessions count", async () => {
  const pages: Record<string, unknown> = {
    "/checkout/sessions?payment_intent=pi_1&limit=100": { has_more: true, data: [{ id: "cs_a", payment_intent: "pi_1", amount_total: 1000, currency: "eur" }, { id: "cs_other", payment_intent: "pi_OTHER", amount_total: 5, currency: "eur" }] },
    "/checkout/sessions?payment_intent=pi_1&limit=100&starting_after=cs_other": { has_more: false, data: [{ id: "cs_b", payment_intent: "pi_1", amount_total: 1000, currency: "eur" }] },
  };
  const { f, calls } = routed((url) => (url === "/refunds/re_1" ? { body: { id: "re_1", amount: 400, currency: "eur", status: "succeeded", charge: "ch_1", payment_intent: "pi_1", reason: "requested_by_customer", metadata: { licensehub_refund_id: "lh_1" } } } : pages[url] ? { body: pages[url] } : { status: 404, body: { error: { code: "resource_missing" } } }));
  const out = await provider(f).resolveActivity!({ kind: "refund", objectId: "re_1", livemode: false });
  assert.deepEqual(out, { found: true, kind: "refund", objectId: "re_1", chargeId: "ch_1", paymentIntentId: "pi_1", amountCents: 400, currency: "EUR", status: "succeeded", reason: "requested_by_customer", dueBy: null, licensehubRefundId: "lh_1", checkouts: [{ providerPaymentId: "cs_a", amountCents: 1000, currency: "EUR", paymentIntentId: "pi_1" }, { providerPaymentId: "cs_b", amountCents: 1000, currency: "EUR", paymentIntentId: "pi_1" }] });
  assert.equal(calls.length, 3, "refund + two pages");
});

test("resolveActivity: a dispute without a payment intent is traced through its charge; the evidence deadline is read", async () => {
  const { f } = routed((url) => {
    if (url === "/disputes/du_1") return { body: { id: "du_1", amount: 1000, currency: "eur", status: "needs_response", charge: "ch_9", payment_intent: null, reason: "fraudulent", evidence_details: { due_by: 1_893_456_000 } } };
    if (url === "/charges/ch_9") return { body: { id: "ch_9", payment_intent: "pi_9" } };
    if (url.startsWith("/checkout/sessions?payment_intent=pi_9")) return { body: { has_more: false, data: [{ id: "cs_z", payment_intent: "pi_9", amount_total: 1000, currency: "eur" }] } };
    return { status: 404 };
  });
  const out = await provider(f).resolveActivity!({ kind: "dispute", objectId: "du_1", livemode: null });
  assert.ok(out.found);
  assert.equal(out.paymentIntentId, "pi_9");
  assert.equal(out.dueBy?.toISOString(), "2030-01-01T00:00:00.000Z");
  assert.deepEqual(out.checkouts.map((c) => c.providerPaymentId), ["cs_z"]);
});

test("resolveActivity: not found = not ours; every other failure is thrown so the event is NOT acknowledged", async () => {
  const run = (r: { status?: number; body?: unknown } | "hang", timeoutMs?: number) => createStripeProvider({ secretKey: "sk_test_x", webhookSecret: SECRET, fetch: routed(() => r).f, now: () => NOW, timeoutMs }).resolveActivity!({ kind: "dispute", objectId: "du_1", livemode: null });
  assert.deepEqual(await run({ status: 404, body: { error: { code: "resource_missing" } } }), { found: false, reason: "not_found" });
  for (const [status, outcome] of [[500, "unknown"], [503, "unknown"], [429, "not_done"], [403, "not_done"], [401, "not_done"]] as const) {
    await assert.rejects(() => run({ status, body: { error: { code: "x" } } }), (e: unknown) => e instanceof PaymentProviderError && e.outcome === outcome, `HTTP ${status}`);
  }
  await assert.rejects(() => run("hang", 20), (e: unknown) => e instanceof PaymentProviderError && e.reason === "timeout" && e.outcome === "unknown");
  await assert.rejects(() => run({ body: { id: "du_OTHER", amount: 1, currency: "eur", status: "lost" } }), (e: unknown) => e instanceof PaymentProviderError && e.reason === "malformed_response");
  await assert.rejects(() => run({ body: { id: "du_1", amount: "10", currency: "eur", status: "lost" } }), PaymentProviderError);
});

test("resolveActivity: the event's mode must match the key's mode (no call is made otherwise); an unusable id is refused locally; too many pages are not guessed at", async () => {
  const { f, calls } = routed(() => ({ body: {} }));
  const p = provider(f);
  assert.deepEqual(await p.resolveActivity!({ kind: "dispute", objectId: "du_1", livemode: true }), { found: false, reason: "mode_mismatch" });
  assert.deepEqual(await p.resolveActivity!({ kind: "dispute", objectId: "re_1", livemode: false }), { found: false, reason: "not_found" }, "a refund id is not a dispute id");
  assert.deepEqual(await p.resolveActivity!({ kind: "refund", objectId: "re_../x", livemode: false }), { found: false, reason: "not_found" });
  assert.equal(calls.length, 0);
  const endless = routed((url) => (url.startsWith("/refunds/") ? { body: { id: "re_1", amount: 1, currency: "eur", status: "succeeded", payment_intent: "pi_1" } } : { body: { has_more: true, data: [{ id: `cs_${Math.random()}`, payment_intent: "pi_1", amount_total: 1, currency: "eur" }] } }));
  await assert.rejects(() => provider(endless.f).resolveActivity!({ kind: "refund", objectId: "re_1", livemode: null }), (e: unknown) => e instanceof PaymentProviderError && e.reason === "too_many_results");
  assert.equal(endless.calls.filter((c) => c.startsWith("/checkout/sessions")).length, MAX_SESSION_PAGES);
});

test("paymentSummary (reconciliation): status, amount, payment intent and the refunded total from the expanded latest charge", async () => {
  const { f, calls } = stubFetch({ "/checkout/sessions/cs_test_r": { id: "cs_test_r", status: "complete", payment_status: "paid", amount_total: 12_500, currency: "eur", payment_intent: { id: "pi_test_r", latest_charge: { amount_refunded: 2_500 } } } });
  const s = await provider(f).paymentSummary!("cs_test_r");
  assert.deepEqual(s, { status: "paid", amountCents: 12_500, currency: "EUR", transactionId: "pi_test_r", refundedCents: 2_500 });
  assert.match(decodeURIComponent(calls[0].url), /expand\[\]=payment_intent\.latest_charge/);
  assert.equal(calls[0].method, "GET", "read-only");
  // A paid session whose refunded total Stripe did not report is not guessed as zero.
  const { f: g } = stubFetch({ "/checkout/sessions/cs_test_q": { id: "cs_test_q", status: "complete", payment_status: "paid", amount_total: 100, currency: "eur", payment_intent: "pi_test_q" } });
  await assert.rejects(provider(g).paymentSummary!("cs_test_q"), PaymentProviderError);
});

test("checkout events carry the payment intent as the transaction id, for reconciliation", () => {
  const body = JSON.stringify({ id: "evt_tx", type: "checkout.session.completed", data: { object: { id: "cs_test_tx", amount_total: 100, currency: "eur", status: "complete", payment_status: "paid", payment_intent: "pi_test_tx" } } });
  const e = provider(stubFetch({}).f).verifyWebhook({ rawBody: body, headers: { "stripe-signature": sign(body) } }) as ProviderEvent;
  assert.equal(e.transactionId, "pi_test_tx");
});

// The Stripe adapter against a stubbed Stripe API (no network, no real keys). What is proven here: signatures are verified over the raw
// body with a replay window, events map to LicenseHub's vocabulary, irrelevant events are ignored, and every write is idempotent.
// A real Stripe test-mode run is still required before go-live (docs/PAYMENTS-STRIPE.md).

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { IgnoredWebhookEvent, PaymentProviderError, WebhookVerificationError } from "../payment";
import { createStripeProvider, formEncode, verifyStripeSignature } from "./stripe";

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
  assert.equal(Number(sent.get("expires_at")), nowS + 30 * 60);
});

test("webhook events map to LicenseHub events; unrelated events are ignored, not errors", () => {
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
  assert.throws(() => ev("refund.created", { ...refund, metadata: {} }), IgnoredWebhookEvent, "a refund made outside LicenseHub");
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

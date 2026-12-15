// The PayPal adapter against a stubbed PayPal REST API (no network, no credentials). Proves the request shapes, the idempotency headers, the
// raw-body webhook verification, the event mapping and the capture/refund edge cases. A PayPal SANDBOX run is still required before live
// credentials (docs/PAYMENTS-PAYPAL.md).

import assert from "node:assert/strict";
import { test } from "node:test";
import { IgnoredWebhookEvent, PaymentProviderError, WebhookVerificationError, type ProviderEvent } from "../payment";
import { centsToPayPal, createPayPalProvider, orderState, parsePaymentMarker, parseRefundMarker, payPalToCents, paymentMarker, refundMarker } from "./paypal";
import { loadConfig, parsePaymentProviders, parsePayPalConfig } from "../config";
import { checkoutProvider, checkoutProviders, providerForPayment, webhookProvider } from "./index";
import { unconfiguredPaymentProvider } from "../payment";

const BASE = "https://api-m.sandbox.paypal.com";
type Call = { method: string; url: string; headers: Record<string, string>; body: string | undefined };

/** A tiny scripted PayPal: `routes` answers by "METHOD path" (query stripped); every call is recorded. */
function stubPayPal(routes: Record<string, (c: Call) => Response>) {
  const calls: Call[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const c: Call = { method: init?.method ?? "GET", url: u, headers: (init?.headers ?? {}) as Record<string, string>, body: init?.body as string | undefined };
    calls.push(c);
    if (u === `${BASE}/v1/oauth2/token`) return Response.json({ access_token: `tok-${calls.filter((x) => x.url.endsWith("/oauth2/token")).length}`, token_type: "Bearer", expires_in: 32_000 });
    const key = `${c.method} ${u.slice(BASE.length).split("?")[0]}`;
    const h = routes[key];
    return h ? h(c) : Response.json({ name: "RESOURCE_NOT_FOUND", details: [{ issue: "INVALID_RESOURCE_ID" }] }, { status: 404 });
  }) as typeof fetch;
  return { calls, fetch: f };
}

const NOW = new Date("2030-01-15T10:00:00.000Z");
const provider = (routes: Record<string, (c: Call) => Response>) => {
  const stub = stubPayPal(routes);
  return { stub, p: createPayPalProvider({ clientId: "client-id-sandbox-0000000001", clientSecret: "client-secret-sandbox-000001", webhookId: "WH12345ABCDE", environment: "sandbox", fetch: stub.fetch, now: () => NOW }) };
};

const ORDER = "5O190127TN364715T";
const order = (over: Record<string, unknown> = {}, unit: Record<string, unknown> = {}) => ({ id: ORDER, status: "CREATED", purchase_units: [{ reference_id: "order-1", custom_id: paymentMarker("pay-00000001", "order-0000001"), amount: { currency_code: "EUR", value: "125.00" }, ...unit }], links: [{ rel: "payer-action", href: `https://www.sandbox.paypal.com/checkoutnow?token=${ORDER}` }], ...over });
const captured = (status = "COMPLETED", extra: Record<string, unknown> = {}) => order({ status: "COMPLETED" }, { payments: { captures: [{ id: "3C679366HH908993F", status, amount: { currency_code: "EUR", value: "125.00" } }], ...extra } });

test("money: cents to PayPal's decimal strings and back, strictly", () => {
  assert.equal(centsToPayPal(12_500), "125.00");
  assert.equal(centsToPayPal(5), "0.05");
  assert.equal(centsToPayPal(1_999), "19.99");
  assert.throws(() => centsToPayPal(-1));
  assert.throws(() => centsToPayPal(1.5));
  assert.equal(payPalToCents("125.00"), 12_500);
  assert.equal(payPalToCents("19.9"), 1_990);
  assert.equal(payPalToCents("7"), 700);
  for (const bad of ["-1.00", "1e3", "1.234", " 1.00", "", "1,00", null, 12]) assert.equal(payPalToCents(bad), null, String(bad));
});

test("markers round-trip and reject anything else", () => {
  assert.deepEqual(parsePaymentMarker(paymentMarker("3f2b1c9e-1111-4222-8333-444455556666", "cmorder000001")), { paymentId: "3f2b1c9e-1111-4222-8333-444455556666", orderId: "cmorder000001" });
  assert.deepEqual(parseRefundMarker(refundMarker("cmrefund0000001", ORDER)), { refundId: "cmrefund0000001", paypalOrderId: ORDER });
  for (const bad of ["", "x", "lh_short_ORDER", "a.b", "lh_cmrefund0000001_ORDER-WITH-DASH", null]) {
    assert.equal(parsePaymentMarker(bad), undefined);
    assert.equal(parseRefundMarker(bad), null);
  }
});

test("createCheckout: server-side order with the server's amount, idempotency key, attempt marker, no shipping; returns PayPal's approval link", async () => {
  const { stub, p } = provider({ "POST /v2/checkout/orders": () => Response.json(order({ status: "PAYER_ACTION_REQUIRED" })) });
  const out = await p.createCheckout({ orderId: "order-0000001", paymentId: "pay-00000001", orderNumber: "TB-1001", amountCents: 12_500, currency: "EUR", idempotencyKey: "order-0000001:pay-key-0001", successUrl: "https://shop.test/checkout/return?order=order-0000001", cancelUrl: "https://shop.test/checkout?cancelled=order-0000001" });
  assert.deepEqual(out, { providerPaymentId: ORDER, redirectUrl: `https://www.sandbox.paypal.com/checkoutnow?token=${ORDER}` });
  const create = stub.calls.find((c) => c.url.endsWith("/v2/checkout/orders"))!;
  assert.equal(create.headers["PayPal-Request-Id"], "create-order-0000001:pay-key-0001");
  assert.match(create.headers.Authorization, /^Bearer tok-/);
  const body = JSON.parse(create.body!);
  assert.equal(body.intent, "CAPTURE");
  assert.deepEqual(body.purchase_units[0].amount, { currency_code: "EUR", value: "125.00" });
  assert.equal(body.purchase_units[0].custom_id, "pay-00000001.order-0000001");
  assert.equal(body.payment_source.paypal.experience_context.shipping_preference, "NO_SHIPPING");
  assert.equal(body.payment_source.paypal.experience_context.user_action, "PAY_NOW");
  // The OAuth token is fetched once and reused.
  await p.retrievePayment(ORDER).catch(() => undefined);
  assert.equal(stub.calls.filter((c) => c.url.endsWith("/v1/oauth2/token")).length, 1);
});

test("createCheckout refuses a currency PayPal would interpret with other minor units, without calling PayPal", async () => {
  const { stub, p } = provider({});
  await assert.rejects(p.createCheckout({ orderId: "o", orderNumber: "n", amountCents: 100, currency: "JPY", idempotencyKey: "k", successUrl: "https://x/ok", cancelUrl: "https://x/no" }), (e) => e instanceof PaymentProviderError && e.outcome === "not_done" && e.reason === "unsupported_currency");
  assert.equal(stub.calls.length, 0);
});

test("a revoked token is replaced once and the call repeated with the SAME request id", async () => {
  let first = true;
  const { stub, p } = provider({
    "POST /v2/checkout/orders": () => {
      if (first) {
        first = false;
        return Response.json({ name: "AUTHENTICATION_FAILURE" }, { status: 401 });
      }
      return Response.json(order());
    },
  });
  await p.createCheckout({ orderId: "order-0000001", orderNumber: "n", amountCents: 12_500, currency: "EUR", idempotencyKey: "k-1", successUrl: "https://x/ok", cancelUrl: "https://x/no" });
  const creates = stub.calls.filter((c) => c.url.endsWith("/v2/checkout/orders"));
  assert.equal(creates.length, 2);
  assert.equal(creates[0].headers["PayPal-Request-Id"], creates[1].headers["PayPal-Request-Id"]);
  assert.equal(stub.calls.filter((c) => c.url.endsWith("/oauth2/token")).length, 2);
});

test("retrievePayment / orderState: created and approved are uncaptured; pending capture is money in flight; voided and declined are failed", async () => {
  assert.deepEqual([orderState(order()).status, orderState(order()).uncaptured], ["pending", true]);
  assert.deepEqual([orderState(order({ status: "APPROVED" })).status, orderState(order({ status: "APPROVED" })).uncaptured], ["pending", true]);
  assert.deepEqual([orderState(order({ status: "VOIDED" })).status], ["failed"]);
  const pend = orderState(captured("PENDING"));
  assert.deepEqual([pend.status, pend.uncaptured, pend.transactionId], ["pending", undefined, "3C679366HH908993F"]);
  assert.equal(orderState(captured("DECLINED")).status, "failed");
  assert.equal(orderState(captured("PARTIALLY_REFUNDED")).status, "paid", "a refund does not unpay: refunds are the ledger's");
  const { p } = provider({ [`GET /v2/checkout/orders/${ORDER}`]: () => Response.json(captured()) });
  assert.deepEqual(await p.retrievePayment(ORDER), { status: "paid", amountCents: 12_500, currency: "EUR", transactionId: "3C679366HH908993F" });
  await assert.rejects(p.retrievePayment("../../v1/oauth2/token"), PaymentProviderError, "a reference that is not an order id never reaches a URL");
});

test("capturePayment: one capture with a stable request id, answered as a deterministic paid event", async () => {
  const { stub, p } = provider({ [`POST /v2/checkout/orders/${ORDER}/capture`]: () => Response.json(captured()) });
  const evt = await p.capturePayment!({ providerPaymentId: ORDER, idempotencyKey: "pay-00000001" });
  assert.deepEqual(evt, { id: "pp_capture_3C679366HH908993F_COMPLETED", type: "payment.paid", providerPaymentId: ORDER, amountCents: 12_500, currency: "EUR", paymentRef: { paymentId: "pay-00000001", orderId: "order-0000001" }, transactionId: "3C679366HH908993F" } satisfies ProviderEvent);
  assert.equal(stub.calls.find((c) => c.url.endsWith("/capture"))!.headers["PayPal-Request-Id"], "capture-pay-00000001");
});

test("capturePayment: an order already captured reports the EXISTING capture (same event id), never a second one", async () => {
  const { stub, p } = provider({
    [`POST /v2/checkout/orders/${ORDER}/capture`]: () => Response.json({ name: "UNPROCESSABLE_ENTITY", details: [{ issue: "ORDER_ALREADY_CAPTURED" }] }, { status: 422 }),
    [`GET /v2/checkout/orders/${ORDER}`]: () => Response.json(captured()),
  });
  const evt = await p.capturePayment!({ providerPaymentId: ORDER, idempotencyKey: "pay-00000001" });
  assert.equal(evt.id, "pp_capture_3C679366HH908993F_COMPLETED");
  assert.equal(stub.calls.filter((c) => c.url.endsWith("/capture")).length, 1);
});

test("capturePayment: a declined funding source is a refusal (not_done, INSTRUMENT_DECLINED); a timeout with nothing captured stays unknown", async () => {
  const declined = provider({ [`POST /v2/checkout/orders/${ORDER}/capture`]: () => Response.json({ name: "UNPROCESSABLE_ENTITY", details: [{ issue: "INSTRUMENT_DECLINED" }] }, { status: 422 }) });
  await assert.rejects(declined.p.capturePayment!({ providerPaymentId: ORDER, idempotencyKey: "pay-1" }), (e) => e instanceof PaymentProviderError && e.outcome === "not_done" && e.reason === "INSTRUMENT_DECLINED");
  const down = provider({ [`POST /v2/checkout/orders/${ORDER}/capture`]: () => Response.json({}, { status: 503 }), [`GET /v2/checkout/orders/${ORDER}`]: () => Response.json(order({ status: "APPROVED" })) });
  await assert.rejects(down.p.capturePayment!({ providerPaymentId: ORDER, idempotencyKey: "pay-1" }), (e) => e instanceof PaymentProviderError && e.outcome === "unknown");
  // ... but if the 5xx DID capture, the lookup finds it and reports it.
  const ghost = provider({ [`POST /v2/checkout/orders/${ORDER}/capture`]: () => Response.json({}, { status: 500 }), [`GET /v2/checkout/orders/${ORDER}`]: () => Response.json(captured()) });
  assert.equal((await ghost.p.capturePayment!({ providerPaymentId: ORDER, idempotencyKey: "pay-1" })).type, "payment.paid");
});

test("refundPayment: partial amount to the capture, request id and marker from the ledger id; a refund already made for that id is returned, not repeated", async () => {
  const { stub, p } = provider({
    [`GET /v2/checkout/orders/${ORDER}`]: () => Response.json(captured()),
    "POST /v2/payments/captures/3C679366HH908993F/refund": () => Response.json({ id: "1JU08902781691411", status: "COMPLETED" }, { status: 201 }),
  });
  assert.deepEqual(await p.refundPayment({ providerPaymentId: ORDER, amountCents: 2_550, idempotencyKey: "cmrefund0000001" }), { providerRefundId: "1JU08902781691411", status: "succeeded" });
  const post = stub.calls.find((c) => c.url.endsWith("/refund"))!;
  assert.equal(post.headers["PayPal-Request-Id"], "refund-cmrefund0000001");
  assert.deepEqual(JSON.parse(post.body!).amount, { currency_code: "EUR", value: "25.50" });
  assert.equal(JSON.parse(post.body!).custom_id, refundMarker("cmrefund0000001", ORDER));

  const again = provider({ [`GET /v2/checkout/orders/${ORDER}`]: () => Response.json(captured("PARTIALLY_REFUNDED", { refunds: [{ id: "1JU08902781691411", status: "PENDING", custom_id: refundMarker("cmrefund0000001", ORDER), amount: { currency_code: "EUR", value: "25.50" } }] })) });
  assert.deepEqual(await again.p.refundPayment({ providerPaymentId: ORDER, amountCents: 2_550, idempotencyKey: "cmrefund0000001" }), { providerRefundId: "1JU08902781691411", status: "processing" });
  assert.equal(again.stub.calls.filter((c) => c.url.endsWith("/refund")).length, 0);

  const unpaid = provider({ [`GET /v2/checkout/orders/${ORDER}`]: () => Response.json(order({ status: "APPROVED" })) });
  await assert.rejects(unpaid.p.refundPayment({ providerPaymentId: ORDER, amountCents: 100, idempotencyKey: "cmrefund0000002" }), (e) => e instanceof PaymentProviderError && e.outcome === "not_done");
});

// ---------- webhooks ----------

const HEADERS = { "paypal-transmission-id": "69cd13f0-d67a-11e5-baa3-778b53f4ae55", "paypal-transmission-time": "2030-01-15T09:59:30Z", "paypal-transmission-sig": "c2lnbmF0dXJl", "paypal-cert-url": "https://api.sandbox.paypal.com/v1/notifications/certs/CERT-360caa42", "paypal-auth-algo": "SHA256withRSA" };
const verifying = (status = "SUCCESS", routes: Record<string, (c: Call) => Response> = {}) => provider({ "POST /v1/notifications/verify-webhook-signature": () => Response.json({ verification_status: status }), ...routes });

test("verifyWebhook sends PayPal the EXACT raw body (never re-serialised) with the configured webhook id", async () => {
  const { stub, p } = verifying();
  // Spacing and key order that JSON.stringify(JSON.parse(...)) would change.
  const raw = `{ "id":"WH-1",  "event_type" : "PAYMENT.CAPTURE.COMPLETED", "resource": {"id":"3C679366HH908993F","status":"COMPLETED","amount":{"value":"125.00","currency_code":"EUR"},"supplementary_data":{"related_ids":{"order_id":"${ORDER}"}}} }`;
  const evt = await p.verifyWebhook({ rawBody: raw, headers: HEADERS });
  const sent = stub.calls.find((c) => c.url.endsWith("/verify-webhook-signature"))!.body!;
  assert.ok(sent.endsWith(`"webhook_event":${raw}}`), "raw bytes placed verbatim");
  const parsed = JSON.parse(sent);
  assert.deepEqual([parsed.webhook_id, parsed.transmission_id, parsed.auth_algo, parsed.cert_url], ["WH12345ABCDE", HEADERS["paypal-transmission-id"], "SHA256withRSA", HEADERS["paypal-cert-url"]]);
  assert.deepEqual(evt, { id: "WH-1", providerPaymentId: ORDER, amountCents: 12_500, currency: "EUR", transactionId: "3C679366HH908993F", type: "payment.paid" });
});

test("verifyWebhook refuses: PayPal says FAILURE; missing headers; a certificate not on paypal.com; a stale transmission; a body that is not one JSON object", async () => {
  const body = JSON.stringify({ id: "WH-2", event_type: "PAYMENT.CAPTURE.COMPLETED", resource: {} });
  await assert.rejects((await verifying("FAILURE")).p.verifyWebhook({ rawBody: body, headers: HEADERS }), WebhookVerificationError);
  const quiet = verifying();
  const { "paypal-transmission-sig": _sig, ...noSig } = HEADERS;
  void _sig;
  await assert.rejects(quiet.p.verifyWebhook({ rawBody: body, headers: noSig }), WebhookVerificationError);
  await assert.rejects(quiet.p.verifyWebhook({ rawBody: body, headers: { ...HEADERS, "paypal-cert-url": "https://evil.example/cert" } }), WebhookVerificationError);
  await assert.rejects(quiet.p.verifyWebhook({ rawBody: body, headers: { ...HEADERS, "paypal-cert-url": "https://paypal.com.evil.example/cert" } }), WebhookVerificationError);
  await assert.rejects(quiet.p.verifyWebhook({ rawBody: body, headers: { ...HEADERS, "paypal-transmission-time": "2029-01-01T00:00:00Z" } }), WebhookVerificationError);
  await assert.rejects(quiet.p.verifyWebhook({ rawBody: `${body}, "x"`, headers: HEADERS }), WebhookVerificationError);
  await assert.rejects(quiet.p.verifyWebhook({ rawBody: "[1]", headers: HEADERS }), WebhookVerificationError);
  assert.equal(quiet.stub.calls.length, 0, "nothing refused before verification reached PayPal");
});

test("verifyWebhook: PayPal unreachable is a PaymentProviderError (answered 503, retried), never an acknowledgement", async () => {
  const { p } = provider({ "POST /v1/notifications/verify-webhook-signature": () => Response.json({}, { status: 503 }) });
  await assert.rejects(p.verifyWebhook({ rawBody: JSON.stringify({ id: "WH-3", event_type: "PAYMENT.CAPTURE.COMPLETED", resource: {} }), headers: HEADERS }), (e) => e instanceof PaymentProviderError && !(e instanceof WebhookVerificationError));
});

test("event mapping after verification", async () => {
  const { p } = verifying();
  const ev = (event_type: string, resource: unknown, id = `WH-${event_type.replace(/[^A-Z]/g, "")}`) => p.verifyWebhook({ rawBody: JSON.stringify({ id, event_type, resource }), headers: HEADERS });
  const approved = (await ev("CHECKOUT.ORDER.APPROVED", order({ status: "APPROVED" }))) as ProviderEvent;
  assert.deepEqual([approved.type, approved.approved, approved.providerPaymentId, approved.amountCents, approved.paymentRef?.paymentId], ["payment.pending", true, ORDER, 12_500, "pay-00000001"]);
  assert.deepEqual([((await ev("CHECKOUT.PAYMENT-APPROVAL.REVERSED", order())) as ProviderEvent).type, ((await ev("CHECKOUT.PAYMENT-APPROVAL.REVERSED", order())) as ProviderEvent).failureCode], ["payment.failed", "approval_reversed"]);
  const cap = { id: "3C679366HH908993F", amount: { currency_code: "EUR", value: "125.00" }, links: [{ rel: "up", href: `${BASE}/v2/checkout/orders/${ORDER}` }] };
  assert.equal(((await ev("PAYMENT.CAPTURE.PENDING", cap)) as ProviderEvent).type, "payment.pending");
  assert.equal(((await ev("PAYMENT.CAPTURE.DENIED", cap)) as ProviderEvent).failureCode, "capture_denied");
  assert.equal(((await ev("PAYMENT.CAPTURE.COMPLETED", cap)) as ProviderEvent).providerPaymentId, ORDER, "order id from the capture's 'up' link when supplementary data is absent");
  const ours = { id: "1JU08902781691411", status: "COMPLETED", amount: { currency_code: "EUR", value: "25.50" }, custom_id: refundMarker("cmrefund0000001", ORDER) };
  assert.deepEqual(await ev("PAYMENT.CAPTURE.REFUNDED", ours), { id: "WH-PAYMENTCAPTUREREFUNDED", type: "refund.succeeded", providerPaymentId: ORDER, providerRefundId: "1JU08902781691411", amountCents: 2_550, currency: "EUR" });
  assert.equal(((await ev("PAYMENT.REFUND.FAILED", { ...ours, status: "FAILED" })) as ProviderEvent).type, "refund.failed");
  assert.deepEqual(await ev("PAYMENT.CAPTURE.REFUNDED", { ...ours, custom_id: undefined }), { id: "WH-PAYMENTCAPTUREREFUNDED", type: "refund.activity", objectId: "1JU08902781691411", livemode: null, providerEventType: "PAYMENT.CAPTURE.REFUNDED" });
  await assert.rejects(ev("PAYMENT.REFUND.FAILED", { ...ours, custom_id: undefined }), IgnoredWebhookEvent, "a failed refund we did not make moved no money");
  assert.equal(((await ev("PAYMENT.CAPTURE.REVERSED", { id: "REV1234567" })) as { type: string }).type, "refund.activity");
  assert.equal(((await ev("CUSTOMER.DISPUTE.CREATED", { dispute_id: "PP-D-12345" })) as { type: string; objectId: string }).objectId, "PP-D-12345");
  await assert.rejects(ev("BILLING.SUBSCRIPTION.CREATED", {}), IgnoredWebhookEvent);
  await assert.rejects(ev("PAYMENT.CAPTURE.COMPLETED", { id: "x" }), IgnoredWebhookEvent, "a capture without an order id cannot be matched to anything");
});

test("resolveActivity: a dashboard refund is read back from PayPal and traced to its order through the capture", async () => {
  const { p } = provider({
    "GET /v2/payments/refunds/1JU08902781691411": () => Response.json({ id: "1JU08902781691411", status: "COMPLETED", amount: { currency_code: "EUR", value: "10.00" }, links: [{ rel: "up", href: `${BASE}/v2/payments/captures/3C679366HH908993F` }] }),
    "GET /v2/payments/captures/3C679366HH908993F": () => Response.json({ id: "3C679366HH908993F", amount: { currency_code: "EUR", value: "125.00" }, supplementary_data: { related_ids: { order_id: ORDER } } }),
    "GET /v1/customer/disputes/PP-D-12345": () => Response.json({ dispute_id: "PP-D-12345", status: "WAITING_FOR_SELLER_RESPONSE", reason: "MERCHANDISE_OR_SERVICE_NOT_RECEIVED", dispute_amount: { currency_code: "EUR", value: "125.00" }, seller_response_due_date: "2030-01-25T10:00:00.000Z", disputed_transactions: [{ seller_transaction_id: "3C679366HH908993F" }] }),
  });
  const r = await p.resolveActivity!({ kind: "refund", objectId: "1JU08902781691411", livemode: null });
  assert.ok(r.found);
  assert.deepEqual([r.amountCents, r.status, r.paymentIntentId, r.checkouts], [1_000, "completed", "3C679366HH908993F", [{ providerPaymentId: ORDER, amountCents: 12_500, currency: "EUR", paymentIntentId: "3C679366HH908993F" }]]);
  const d = await p.resolveActivity!({ kind: "dispute", objectId: "PP-D-12345", livemode: null });
  assert.ok(d.found);
  assert.deepEqual([d.kind, d.amountCents, d.dueBy?.toISOString(), d.checkouts[0]?.providerPaymentId], ["dispute", 12_500, "2030-01-25T10:00:00.000Z", ORDER]);
  assert.deepEqual(await p.resolveActivity!({ kind: "dispute", objectId: "PP-D-404", livemode: null }), { found: false, reason: "not_found" });
});

test("paymentSummary: the refunded total counts COMPLETED refunds only", async () => {
  const { p } = provider({ [`GET /v2/checkout/orders/${ORDER}`]: () => Response.json(captured("PARTIALLY_REFUNDED", { refunds: [{ id: "R1", status: "COMPLETED", amount: { currency_code: "EUR", value: "10.00" } }, { id: "R2", status: "PENDING", amount: { currency_code: "EUR", value: "5.00" } }] })) });
  const s = await p.paymentSummary!(ORDER);
  assert.deepEqual([s.status, s.refundedCents, s.transactionId], ["paid", 1_000, "3C679366HH908993F"]);
});

// ---------- configuration and provider selection ----------

const PAYPAL_ENV = { PAYPAL_CLIENT_ID: "client-id-sandbox-0000000001", PAYPAL_CLIENT_SECRET: "client-secret-sandbox-000001", PAYPAL_WEBHOOK_ID: "WH12345ABCDE", PAYPAL_ENVIRONMENT: "sandbox" };
const ENABLED = { COMMERCE_ENABLED: "true", NEXT_PUBLIC_SITE_URL: "https://shop.test", DATABASE_URL: "postgresql://x", ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"), TAX_RULES_JSON: "[]" };

test("PAYMENT_PROVIDERS lists several providers; PAYMENT_PROVIDER alone still works; PAYMENT_PROVIDERS wins", () => {
  assert.deepEqual(parsePaymentProviders({ PAYMENT_PROVIDERS: " Stripe, paypal ,stripe" }), ["stripe", "paypal"]);
  assert.deepEqual(parsePaymentProviders({ PAYMENT_PROVIDER: "stripe" }), ["stripe"]);
  assert.deepEqual(parsePaymentProviders({ PAYMENT_PROVIDER: "stripe", PAYMENT_PROVIDERS: "paypal" }), ["paypal"]);
  assert.deepEqual(parsePaymentProviders({}), []);
});

test("PayPal configuration fails closed: every variable required, environment never defaulted; problems name variables, never values", () => {
  assert.equal(parsePayPalConfig(PAYPAL_ENV).config?.environment, "sandbox");
  assert.equal(parsePayPalConfig({ ...PAYPAL_ENV, PAYPAL_ENVIRONMENT: "" }).config, null);
  assert.equal(parsePayPalConfig({ ...PAYPAL_ENV, PAYPAL_ENVIRONMENT: "production" }).config, null);
  const onlyPaypal = loadConfig({ ...ENABLED, PAYMENT_PROVIDERS: "paypal", PAYPAL_CLIENT_ID: "client-id-sandbox-0000000001" });
  assert.equal(onlyPaypal.enabled, false);
  assert.ok(onlyPaypal.problems.some((p) => p.startsWith("PAYPAL_CLIENT_SECRET")));
  assert.ok(!onlyPaypal.problems.some((p) => p.startsWith("PAYMENT_SECRET_KEY")), "Stripe's variables are not demanded when Stripe is not offered");
  assert.ok(!JSON.stringify(onlyPaypal.problems).includes("client-id-sandbox"));
  const both = loadConfig({ ...ENABLED, PAYMENT_PROVIDERS: "stripe,paypal", PAYMENT_SECRET_KEY: "sk_test_x", PAYMENT_WEBHOOK_SECRET: "whsec_x", ...PAYPAL_ENV });
  assert.deepEqual([both.enabled, both.paymentProvider, both.paymentProviders, both.paypal?.environment], [true, "stripe", ["stripe", "paypal"], "sandbox"]);
  assert.ok(loadConfig({ ...ENABLED, PAYMENT_PROVIDERS: "stripe,bitcoin", PAYMENT_SECRET_KEY: "sk_test_x", PAYMENT_WEBHOOK_SECRET: "whsec_x" }).problems.some((p) => p.includes("unknown payment provider")));
});

test("provider selection: new payments only with an offered provider; existing payments with the provider recorded on them", () => {
  const env = { ...ENABLED, PAYMENT_PROVIDERS: "stripe,paypal", PAYMENT_SECRET_KEY: "sk_test_x", PAYMENT_WEBHOOK_SECRET: "whsec_x", ...PAYPAL_ENV };
  const config = loadConfig(env);
  assert.deepEqual(checkoutProviders(config, env).map((p) => p.key), ["stripe", "paypal"]);
  assert.equal(checkoutProvider(config, env, undefined).key, "stripe", "no choice = the first offered");
  assert.equal(checkoutProvider(config, env, "paypal").key, "paypal");
  assert.equal(checkoutProvider(config, env, "fake"), unconfiguredPaymentProvider, "a provider that is not offered is refused, never swapped");
  // PayPal no longer offered, credentials kept: its old payments are still refunded/settled through PayPal; its webhooks only if retired-listed.
  const stripeOnly = { ...env, PAYMENT_PROVIDERS: "stripe" };
  const c2 = loadConfig(stripeOnly);
  assert.equal(checkoutProvider(c2, stripeOnly, "paypal"), unconfiguredPaymentProvider);
  assert.equal(providerForPayment("paypal", c2, stripeOnly).key, "paypal");
  assert.equal(webhookProvider("paypal", c2, stripeOnly), unconfiguredPaymentProvider);
  assert.equal(webhookProvider("paypal", c2, { ...stripeOnly, PAYMENT_PROVIDERS_RETIRED: "paypal" }).key, "paypal");
  assert.equal(webhookProvider("fake", c2, stripeOnly), unconfiguredPaymentProvider);
  assert.equal(webhookProvider("paypal", { ...config, enabled: false }, env), unconfiguredPaymentProvider, "commerce off: no webhook is processed");
});

// ---------- merchant (payee) verification ----------

test("orderState: with a merchant id configured, an order payable to another merchant is refused; the right merchant and an unconfigured id pass", () => {
  const to = (merchant: string) => order({}, { payee: { merchant_id: merchant, email_address: "x@example.test" } });
  assert.throws(() => orderState(to("OTHERMERCHANT1"), "OURMERCHANT123"), (e: unknown) => e instanceof Error && (e as { reason?: string }).reason === "payee_mismatch");
  assert.equal(orderState(to("OURMERCHANT123"), "OURMERCHANT123").status, "pending");
  assert.equal(orderState(to("OTHERMERCHANT1")).status, "pending", "no PAYPAL_MERCHANT_ID: behaviour unchanged");
});

test("a provider built with a merchant id refuses a captured order whose payee differs, so it can never mark a payment paid", async () => {
  const wrong = captured("COMPLETED");
  (wrong.purchase_units[0] as Record<string, unknown>).payee = { merchant_id: "OTHERMERCHANT1" };
  const stub = stubPayPal({ [`GET /v2/checkout/orders/${ORDER}`]: () => Response.json(wrong) });
  const p = createPayPalProvider({ clientId: "client-id-sandbox-0000000001", clientSecret: "client-secret-sandbox-000001", webhookId: "WH12345ABCDE", environment: "sandbox", merchantId: "OURMERCHANT123", fetch: stub.fetch, now: () => NOW });
  await assert.rejects(p.retrievePayment(ORDER), (e: unknown) => (e as { reason?: string }).reason === "payee_mismatch");
});

test("PAYPAL_MERCHANT_ID is optional, validated when present, and reaches the provider", () => {
  assert.equal(parsePayPalConfig(PAYPAL_ENV).config?.merchantId, undefined);
  assert.equal(parsePayPalConfig({ ...PAYPAL_ENV, PAYPAL_MERCHANT_ID: "ABCDEFGH12345" }).config?.merchantId, "ABCDEFGH12345");
  const bad = parsePayPalConfig({ ...PAYPAL_ENV, PAYPAL_MERCHANT_ID: "not valid!" });
  assert.equal(bad.config, null);
  assert.match(bad.problems.join(" "), /PAYPAL_MERCHANT_ID/);
});

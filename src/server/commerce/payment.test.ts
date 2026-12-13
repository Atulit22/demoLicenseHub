import assert from "node:assert/strict";
import { test } from "node:test";
import { cartOf, ADDRESS, lookupOf, NOW, sellable, TAX } from "./testkit";
import { createOrder, type Order } from "./order";
import {
  applyProviderEvent, beginPayment, getPaymentProvider, PaymentMismatchError, PaymentNotConfiguredError, registerPaymentProvider, unconfiguredPaymentProvider,
  WebhookVerificationError, type PaymentProvider, type PaymentRecord, type ProviderEvent,
} from "./payment";

const placed = (): Order => {
  const r = createOrder({ id: "ord-1", orderNumber: "LH-X", customerId: "c", cart: cartOf({ variantId: "var-1", quantity: 1, unitPriceCents: 10_000 }), lookup: lookupOf(sellable()), billingAddress: ADDRESS, taxConfig: TAX, commerceEnabled: true, now: NOW });
  assert.ok(r.ok);
  return r.order; // 12,500 gross at 25% test tax
};
const start = (order = placed(), existing: PaymentRecord[] = [], key = "key-1") => beginPayment({ order, existing, idempotencyKey: key, paymentId: "pay-1", provider: "test", now: NOW });
const event = (o: Partial<ProviderEvent> = {}): ProviderEvent => ({ id: "evt-1", type: "payment.paid", providerPaymentId: "prov-1", amountCents: 12_500, currency: "EUR", ...o });
const apply = (order: Order, payment: PaymentRecord, e: ProviderEvent, seen: string[] = []) => applyProviderEvent({ order, payment, event: e, processedEventIds: new Set(seen), now: NOW });

/** A stand-in provider that exists only in this test file: proves the abstraction needs nothing Stripe-specific. */
const fakeProvider: PaymentProvider = {
  key: "fake",
  createCheckout: async (i) => ({ providerPaymentId: `fake_${i.idempotencyKey}`, redirectUrl: "https://pay.example.test/x" }),
  retrievePayment: async () => ({ status: "paid", amountCents: 12_500, currency: "EUR" }),
  refundPayment: async (i) => ({ providerRefundId: `re_${i.idempotencyKey}` }),
  verifyWebhook: ({ rawBody, headers }) => {
    if (headers["x-signature"] !== "valid") throw new WebhookVerificationError();
    return JSON.parse(rawBody) as ProviderEvent;
  },
};

test("beginPayment takes the amount from the order total (there is no amount parameter) and moves the order to payment_pending", () => {
  const { order, payment, created } = start();
  assert.equal(created, true);
  assert.deepEqual([payment.amountCents, payment.currency, payment.status, payment.providerPaymentId], [12_500, "EUR", "pending", null]);
  assert.deepEqual([order.status, order.paymentStatus], ["payment_pending", "pending"]);
  assert.equal(beginPayment.length, 1);
});

test("idempotency: the same key returns the same payment and changes nothing; a second charge is refused", () => {
  const first = start();
  const again = start(first.order, [first.payment]);
  assert.equal(again.created, false);
  assert.equal(again.payment, first.payment);
  assert.equal(again.order, first.order);
  assert.throws(() => start(first.order, [first.payment], "key-2"), PaymentMismatchError); // open payment already exists
});

test("a paid event settles the payment and the order; the provider id is bound to the payment", () => {
  const s = start();
  const r = apply(s.order, s.payment, event());
  assert.equal(r.outcome, "applied");
  assert.deepEqual([r.payment.status, r.payment.providerPaymentId, r.order.paymentStatus, r.order.status], ["paid", "prov-1", "paid", "paid"]);
});

test("a failed event fails the payment and the order, and records the provider's code (never card data)", () => {
  const s = start();
  const r = apply(s.order, s.payment, event({ type: "payment.failed", failureCode: "declined" }));
  assert.deepEqual([r.payment.status, r.payment.failureCode, r.order.paymentStatus, r.order.status], ["failed", "declined", "failed", "failed"]);
});

test("replayed events are ignored; out-of-order events cannot undo a final state", () => {
  const s = start();
  const paid = apply(s.order, s.payment, event());
  const replay = apply(paid.order, paid.payment, event(), ["evt-1"]);
  assert.equal(replay.outcome, "duplicate");
  assert.equal(replay.order, paid.order);
  const late = apply(paid.order, paid.payment, event({ id: "evt-2", type: "payment.failed" })); // "failed" after "paid"
  assert.equal(late.outcome, "ignored");
  assert.equal(late.order.status, "paid");
  assert.equal(late.payment.status, "paid");
  const failed = apply(s.order, s.payment, event({ id: "evt-3", type: "payment.failed" }));
  assert.equal(apply(failed.order, failed.payment, event({ id: "evt-4" })).outcome, "ignored"); // "paid" after "failed"
});

test("events that do not match the payment are rejected loudly", () => {
  const s = start();
  assert.throws(() => apply(s.order, s.payment, event({ amountCents: 1 })), PaymentMismatchError);
  assert.throws(() => apply(s.order, s.payment, event({ currency: "USD" })), PaymentMismatchError);
  const bound = apply(s.order, s.payment, event({ type: "payment.authorized" }));
  assert.throws(() => apply(bound.order, bound.payment, event({ id: "e9", providerPaymentId: "other" })), PaymentMismatchError);
});

test("full and partial refunds move payment and order through their refund states", () => {
  const s = start();
  const paid = apply(s.order, s.payment, event());
  const partial = apply(paid.order, paid.payment, event({ id: "r1", type: "payment.refunded", refundedCents: 5_000 }));
  assert.deepEqual([partial.payment.status, partial.order.status], ["partially_refunded", "partially_refunded"]);
  const full = apply(partial.order, partial.payment, event({ id: "r2", type: "payment.refunded", refundedCents: 12_500 }));
  assert.deepEqual([full.payment.status, full.order.status], ["refunded", "refunded"]);
  assert.throws(() => apply(paid.order, paid.payment, event({ id: "r3", type: "payment.refunded", refundedCents: 99_999 })), PaymentMismatchError);
  assert.equal(apply(s.order, s.payment, event({ id: "r4", type: "payment.refunded", refundedCents: 100 })).outcome, "ignored"); // nothing to refund yet
});

test("the provider abstraction: any implementation can be registered; unknown or missing providers refuse everything", async () => {
  assert.equal(getPaymentProvider("fake"), unconfiguredPaymentProvider);
  registerPaymentProvider(fakeProvider);
  const p = getPaymentProvider("fake");
  assert.equal(p.key, "fake");
  assert.equal((await p.createCheckout({ orderId: "o", orderNumber: "n", amountCents: 1, currency: "EUR", idempotencyKey: "k", successUrl: "https://x.test/ok", cancelUrl: "https://x.test/no" })).providerPaymentId, "fake_k");
  assert.deepEqual((await p.verifyWebhook({ rawBody: JSON.stringify(event()), headers: { "x-signature": "valid" } })).id, "evt-1"); // the interface allows an asynchronous verifier (PayPal); callers await
  assert.throws(() => p.verifyWebhook({ rawBody: "{}", headers: { "x-signature": "forged" } }), WebhookVerificationError);

  const none = getPaymentProvider(null);
  await assert.rejects(none.createCheckout({ orderId: "o", orderNumber: "n", amountCents: 1, currency: "EUR", idempotencyKey: "k", successUrl: "", cancelUrl: "" }), PaymentNotConfiguredError);
  await assert.rejects(none.retrievePayment("x"), PaymentNotConfiguredError);
  await assert.rejects(none.refundPayment({ providerPaymentId: "x", amountCents: 1, idempotencyKey: "k" }), PaymentNotConfiguredError);
  assert.throws(() => none.verifyWebhook({ rawBody: "{}", headers: {} }), PaymentNotConfiguredError);
});

test("no payment record or provider field can hold card data", () => {
  const s = start();
  const keys = Object.keys(s.payment).sort();
  assert.deepEqual(keys, ["amountCents", "currency", "failureCode", "id", "idempotencyKey", "orderId", "provider", "providerPaymentId", "status"]);
});

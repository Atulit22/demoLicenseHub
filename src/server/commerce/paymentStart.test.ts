// Unit tests for the pure parts of the payment-start boundary: the stored-amounts check and the configurable payment hold.
// The database behaviour (locking, expiry races, extension) is proven against real PostgreSQL in services/paymentStart.integration.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { CHECKOUT_EXPIRY_MARGIN_S, DEFAULT_PAYMENT_HOLD_MINUTES, loadConfig, parsePaymentHoldMinutes } from "./config";
import { resolvePaymentProvider } from "./providers";
import { setLogSink } from "../logger";
import { orderTotalsConsistent, type Order, type OrderLine } from "./order";
import { PAYMENT_HOLD_MS } from "../repositories/reservations";

const line = (o: Partial<OrderLine> = {}): OrderLine => ({
  id: "o:1", variantId: "v1", productName: "P", variantLabel: null, publisherName: "Pub", sku: null,
  productSnapshot: { slug: "p", licenceType: "perpetual", termMonths: null, devices: 1, users: 1, region: null, platforms: [], taxClass: "standard" },
  quantity: 1, unitPriceCents: 10_000, taxRateBps: 2500, discountCents: 0, taxCents: 2500, totalCents: 12_500, ...o,
});
const order = (items: OrderLine[], o: Partial<Order> = {}): Order => ({
  id: "o", orderNumber: "LH-1", customerId: "c", status: "pending", paymentStatus: "unpaid", fulfilmentStatus: "unfulfilled", currency: "EUR",
  subtotalCents: items.reduce((s, l) => s + l.totalCents - l.taxCents, 0), discountCents: 0, taxCents: items.reduce((s, l) => s + l.taxCents, 0),
  totalCents: items.reduce((s, l) => s + l.totalCents, 0), taxBasis: "rule:x", couponCode: null, billingAddress: {} as Order["billingAddress"], shippingAddress: null,
  items, events: [], createdAt: new Date(0), placedAt: null, ...o,
});

test("stored amounts: a consistent order passes, for one line, several quantities and several lines", () => {
  assert.equal(orderTotalsConsistent(order([line()])), true);
  assert.equal(orderTotalsConsistent(order([line({ quantity: 3, taxCents: 7500, totalCents: 37_500 })])), true);
  assert.equal(orderTotalsConsistent(order([line(), line({ id: "o:2", quantity: 2, unitPriceCents: 5000, taxCents: 2500, totalCents: 12_500 })])), true);
});

test("stored amounts: a tax-inclusive line (net = gross - tax) passes", () => {
  assert.equal(orderTotalsConsistent(order([line({ unitPriceCents: 12_500, taxCents: 2500, totalCents: 12_500 })])), true);
});

test("stored amounts: any disagreement is refused", () => {
  assert.equal(orderTotalsConsistent(order([line()], { totalCents: 12_501 })), false, "order total off by one cent");
  assert.equal(orderTotalsConsistent(order([line()], { subtotalCents: 1 })), false, "subtotal is not the sum of the lines");
  assert.equal(orderTotalsConsistent(order([line()], { taxCents: 0 })), false, "tax is not the sum of the lines");
  assert.equal(orderTotalsConsistent(order([line({ totalCents: 100, taxCents: 0 })])), false, "line is not quantity x price");
  assert.equal(orderTotalsConsistent(order([line({ quantity: 0 })])), false, "zero quantity");
  assert.equal(orderTotalsConsistent(order([])), false, "no lines");
  assert.equal(orderTotalsConsistent(order([line({ unitPriceCents: 0, taxCents: 0, totalCents: 0 })])), false, "nothing to pay");
});

test("payment hold: default 30 minutes, set by PAYMENT_HOLD_MINUTES, and a bad value fails commerce closed instead of being guessed", () => {
  assert.equal(PAYMENT_HOLD_MS, DEFAULT_PAYMENT_HOLD_MINUTES * 60_000);
  assert.equal(loadConfig({}).paymentHoldMs, 30 * 60_000);
  assert.equal(loadConfig({ PAYMENT_HOLD_MINUTES: "45" }).paymentHoldMs, 45 * 60_000);
  const full = { COMMERCE_ENABLED: "true", NEXT_PUBLIC_SITE_URL: "https://x.test", DATABASE_URL: "postgresql://x", PAYMENT_PROVIDER: "stripe", PAYMENT_SECRET_KEY: "s", PAYMENT_WEBHOOK_SECRET: "w", ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"), TAX_RULES_JSON: "[]" };
  assert.equal(loadConfig(full).enabled, true);
  for (const bad of ["0", "4", "5", "10", "29", "121", "-5", "1.5", "abc", "99999"]) {
    const c = loadConfig({ ...full, PAYMENT_HOLD_MINUTES: bad });
    assert.equal(c.enabled, false, `PAYMENT_HOLD_MINUTES=${bad} must not enable commerce`);
    assert.ok(c.problems.some((p) => p.includes("PAYMENT_HOLD_MINUTES must be a whole number from 30 to 120")));
    assert.equal(c.paymentHoldMs, 30 * 60_000, "falls back to the default, never to an unbounded value");
  }
});

test("payment hold: below 30 is refused, exactly 30 and anything up to 120 is accepted", () => {
  const full = { COMMERCE_ENABLED: "true", NEXT_PUBLIC_SITE_URL: "https://x.test", DATABASE_URL: "postgresql://x", PAYMENT_PROVIDER: "stripe", PAYMENT_SECRET_KEY: "s", PAYMENT_WEBHOOK_SECRET: "w", ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"), TAX_RULES_JSON: "[]" };
  assert.equal(parsePaymentHoldMinutes("29"), null, "below");
  assert.equal(parsePaymentHoldMinutes("30"), 30, "equal");
  assert.equal(parsePaymentHoldMinutes("31"), 31, "above");
  assert.equal(parsePaymentHoldMinutes("120"), 120);
  assert.equal(parsePaymentHoldMinutes(undefined), 30, "unset = the default");
  assert.equal(parsePaymentHoldMinutes("  "), 30, "blank = the default");
  for (const [raw, enabled, minutes] of [["29", false, 30], ["30", true, 30], ["31", true, 31], ["120", true, 120]] as const) {
    const c = loadConfig({ ...full, PAYMENT_HOLD_MINUTES: raw });
    assert.equal(c.enabled, enabled, `PAYMENT_HOLD_MINUTES=${raw}`);
    assert.equal(c.paymentHoldMs, minutes * 60_000, `PAYMENT_HOLD_MINUTES=${raw}`);
  }
});

test("an invalid production configuration is refused with a clear error in the log, once, naming the variable but never a value", () => {
  const lines: { level: string; event: string; problems?: unknown }[] = [];
  const raw: string[] = [];
  const restore = setLogSink((line) => {
    raw.push(line);
    lines.push(JSON.parse(line));
  });
  try {
    const prod = { NODE_ENV: "production", COMMERCE_ENABLED: "true", NEXT_PUBLIC_SITE_URL: "https://x.test", DATABASE_URL: "postgresql://x", PAYMENT_PROVIDER: "stripe", PAYMENT_SECRET_KEY: "sk_test_SECRETVALUE", PAYMENT_WEBHOOK_SECRET: "whsec_SECRETVALUE", ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"), TAX_RULES_JSON: "[]", PAYMENT_HOLD_MINUTES: "15" };
    assert.equal(loadConfig(prod).enabled, false);
    loadConfig(prod);
    const errors = lines.filter((l) => l.level === "error" && l.event === "config.commerce_invalid");
    assert.equal(errors.length, 1, "logged once per process, not on every request");
    assert.match(JSON.stringify(errors[0].problems), /PAYMENT_HOLD_MINUTES must be a whole number from 30 to 120/);
    assert.doesNotMatch(raw.join("\n"), /SECRETVALUE/);
    // outside production nothing is logged (development shows it on the configuration screen)
    lines.length = 0;
    loadConfig({ ...prod, NODE_ENV: "development", PAYMENT_HOLD_MINUTES: "20" });
    assert.equal(lines.length, 0);
  } finally {
    restore();
  }
});

test("the Stripe checkout page lasts exactly as long as the validated key hold", async () => {
  const bodies: string[] = [];
  const f = (async (_url: string, init: RequestInit) => {
    bodies.push(String(init.body));
    return Response.json({ id: "cs_1", url: "https://checkout.stripe.com/c/pay/cs_1" });
  }) as unknown as typeof fetch;
  const realFetch = globalThis.fetch;
  globalThis.fetch = f;
  try {
    for (const [raw, minutes] of [["45", 45], ["30", 30], ["10", 30], [undefined, 30]] as const) {
      const p = resolvePaymentProvider("stripe", { env: { PAYMENT_SECRET_KEY: "sk_test_x", PAYMENT_HOLD_MINUTES: raw }, webhookSecret: "whsec_x" });
      const before = Math.floor(Date.now() / 1000);
      await p.createCheckout({ orderId: "o", orderNumber: "LH-1", amountCents: 100, currency: "EUR", idempotencyKey: `k-${raw}`, successUrl: "https://x/s", cancelUrl: "https://x/c" });
      const expires = Number(new URLSearchParams(bodies.at(-1)).get("expires_at"));
      assert.ok(Math.abs(expires - before - minutes * 60 - CHECKOUT_EXPIRY_MARGIN_S) <= 5,`PAYMENT_HOLD_MINUTES=${raw} -> ${minutes} minutes`);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});

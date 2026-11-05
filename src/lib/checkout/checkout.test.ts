import assert from "node:assert/strict";
import { test } from "node:test";
import { LEGAL } from "../legal";
import { checkoutErrorText, paymentKeyFor, returnOutcome } from "./checkout";

const o = (status: string, paymentStatus: string, fulfilmentStatus: string) => returnOutcome({ status, paymentStatus, fulfilmentStatus });

test("the return page reads the order's real state: every combination maps to one outcome", () => {
  assert.equal(o("fulfilled", "paid", "fulfilled"), "licence_ready");
  assert.equal(o("completed", "paid", "fulfilled"), "licence_ready");
  assert.equal(o("paid", "paid", "unfulfilled"), "preparing");
  assert.equal(o("processing", "paid", "processing"), "preparing");
  assert.equal(o("paid", "paid", "failed"), "fulfilment_problem");
  assert.equal(o("failed", "failed", "unfulfilled"), "payment_failed");
  assert.equal(o("cancelled", "unpaid", "unfulfilled"), "payment_failed");
  assert.equal(o("payment_pending", "pending", "unfulfilled"), "waiting");
  assert.equal(o("pending", "unpaid", "unfulfilled"), "waiting");
  assert.equal(o("payment_pending", "authorized", "unfulfilled"), "waiting");
});

test("a paid order is never reported as failed just because a later field looks odd", () => {
  assert.equal(o("paid", "paid", "fulfilled"), "licence_ready");
  assert.equal(o("refunded", "refunded", "fulfilled"), "waiting", "refund states are not part of the return page's story");
});

test("each checkout failure the server can send has its own plain message, with no codes or internals", () => {
  for (const code of ["price_changed", "insufficient_stock", "tax_unavailable", "not_orderable", "empty_cart", "currency_mismatch", "commerce_disabled", "payments_not_configured", "payment_provider_error", "rate_limited", "authentication_required", "network_error"]) {
    const text = checkoutErrorText(code, 409);
    assert.ok(text.length > 15 && !/[_]{1}/.test(text), `${code}: ${text}`);
  }
  const distinct = new Set(["price_changed", "insufficient_stock", "tax_unavailable", "not_orderable"].map((c) => checkoutErrorText(c)));
  assert.equal(distinct.size, 4, "the four checkout refusals are not collapsed into one message");
  assert.match(checkoutErrorText("not_orderable", 422, JSON.stringify({ variantId: "v", reason: "out_of_stock" })), /sold out/);
  assert.match(checkoutErrorText("not_orderable", 422, JSON.stringify({ variantId: "v", reason: "no_selling_price" })), /can't be ordered/);
  assert.match(checkoutErrorText("not_orderable", 422, "not json"), /can't be ordered/);
  assert.equal(checkoutErrorText("reservation_unavailable", 409, "The licence is gone."), "The licence is gone.", "the server's own customer-safe sentence is shown");
  assert.match(checkoutErrorText("whatever", 500), /our side/);
});

test("the payment key is derived from the order key (a retry of one checkout reuses one payment) and fits the server's key shape", () => {
  const key = "co-" + "a".repeat(36);
  assert.equal(paymentKeyFor(key), `${key}-pay`);
  assert.match(paymentKeyFor(key), /^[A-Za-z0-9_-]{8,128}$/);
});

test("the legal texts are versioned placeholders until the real ones are supplied", () => {
  assert.match(LEGAL.termsVersion, /placeholder/);
  assert.match(LEGAL.withdrawalNotice, /Placeholder/);
});

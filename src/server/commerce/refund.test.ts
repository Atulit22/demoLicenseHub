import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "./config";
import { canTransitionRefund, checkRefundAmount, committedCents, lateCaptureRefundAlert, parseRevealedKeyPolicy, refundableCents, succeededCents, REFUND_STATUSES, type LateCaptureRefundProblem } from "./refund";

test("late-capture refund alerts: never claim a refund, always send the operator to the provider first, and an unknown outcome forbids a manual refund", () => {
  const kinds: LateCaptureRefundProblem[] = ["unknown_outcome", "rejected", "failed_after_acceptance", "not_sent"];
  for (const k of kinds) {
    const text = lateCaptureRefundAlert(k, "some_code");
    assert.ok(text.length <= 900, `${k}: must fit the exception summary (${text.length})`);
    assert.doesNotMatch(text, /has been refunded|have refunded|refund (is|has been) (complete|completed|issued)/i, k);
    assert.match(text, /Retry/, k);
  }
  const unknown = lateCaptureRefundAlert("unknown_outcome");
  assert.match(unknown, /MAY ALREADY HAVE BEEN REFUNDED/);
  assert.ok(unknown.indexOf("FIRST open this payment at Stripe") < unknown.indexOf("Retry"), "the provider check comes before the retry");
  assert.match(unknown, /do NOT refund again by hand/);
  assert.match(unknown, /24-hour idempotency window/);
  assert.match(unknown, /not booked here/, "warns that a manual refund is not booked in the local ledger and leaves this refund unresolved");
  for (const k of ["rejected", "failed_after_acceptance"] as const) assert.match(lateCaptureRefundAlert(k), /Check this payment at Stripe first/);
  assert.equal(lateCaptureRefundAlert("rejected", "x<script>\n{bad}").includes("<script>"), false, "provider text is sanitised");
});

test("the revealed-key policy is 'deny' unless it is exactly 'allow'", () => {
  for (const unset of [undefined, "", "deny", "ALLOW", "Allow", "true", "1", "yes", " allow", "allow "]) assert.equal(parseRevealedKeyPolicy(unset), "deny", String(unset));
  assert.equal(parseRevealedKeyPolicy("allow"), "allow");
});

test("loadConfig: REFUND_REVEALED_KEYS is off unless explicitly 'allow' (the shipped default and the .env.example value are both empty)", () => {
  assert.equal(loadConfig({}).refundRevealedKeys, "deny");
  assert.equal(loadConfig({ REFUND_REVEALED_KEYS: "" }).refundRevealedKeys, "deny");
  assert.equal(loadConfig({ REFUND_REVEALED_KEYS: "true" }).refundRevealedKeys, "deny");
  assert.equal(loadConfig({ REFUND_REVEALED_KEYS: "allow" }).refundRevealedKeys, "allow");
  const example = readFileSync(join(process.cwd(), ".env.example"), "utf8");
  assert.match(example, /^REFUND_REVEALED_KEYS=$/m); // documented, with no value
});

test("refundable = payment minus every requested, processing or succeeded refund; failed refunds give their amount back", () => {
  const ledger = [{ status: "succeeded", amountCents: 3_000 }, { status: "processing", amountCents: 2_000 }, { status: "requested", amountCents: 500 }, { status: "failed", amountCents: 4_000 }] as const;
  assert.equal(committedCents(ledger), 5_500);
  assert.equal(succeededCents(ledger), 3_000);
  assert.equal(refundableCents(10_000, ledger), 4_500);
  assert.equal(refundableCents(1_000, ledger), 0); // never negative
});

test("an amount must be a positive whole number of cents within what is refundable", () => {
  assert.equal(checkRefundAmount(4_500, 4_500), null);
  assert.equal(checkRefundAmount(4_501, 4_500), "exceeds_refundable");
  for (const bad of [0, -1, 1.5, NaN, Infinity, "100", null, undefined, 2 ** 60]) assert.equal(checkRefundAmount(bad, 10 ** 12), "invalid_amount", String(bad));
});

test("refund status transitions: succeeded is final; a failed refund can be retried or confirmed late", () => {
  assert.deepEqual([...REFUND_STATUSES], ["requested", "processing", "succeeded", "failed"]);
  assert.equal(canTransitionRefund("requested", "processing"), true);
  assert.equal(canTransitionRefund("processing", "succeeded"), true);
  assert.equal(canTransitionRefund("failed", "processing"), true);
  assert.equal(canTransitionRefund("requested", "succeeded"), false); // never succeeded before it was sent
  for (const to of REFUND_STATUSES) assert.equal(canTransitionRefund("succeeded", to), false);
});

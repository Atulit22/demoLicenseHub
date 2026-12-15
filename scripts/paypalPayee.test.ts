import assert from "node:assert/strict";
import { test } from "node:test";
import { payeeVerdict } from "./paypalPayee";

test("payeeVerdict reports presence and a match without exposing the id", () => {
  const o = { purchase_units: [{ payee: { merchant_id: "ABCDEFGH12345", email_address: "m@example.test" } }] };
  assert.deepEqual(payeeVerdict(o, "ABCDEFGH12345"), { present: true, matches: true, hasEmailPayee: true });
  assert.deepEqual(payeeVerdict(o, "ZZZZZZZZZZZZZ"), { present: true, matches: false, hasEmailPayee: true });
  assert.deepEqual(payeeVerdict(o, undefined), { present: true, matches: null, hasEmailPayee: true });
});

test("a response without a payee is reported as absent, never as a match", () => {
  assert.deepEqual(payeeVerdict({ purchase_units: [{}] }, "ABCDEFGH12345"), { present: false, matches: null, hasEmailPayee: false });
  assert.deepEqual(payeeVerdict(null, "ABCDEFGH12345"), { present: false, matches: null, hasEmailPayee: false });
});

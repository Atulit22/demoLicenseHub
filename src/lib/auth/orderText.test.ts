import assert from "node:assert/strict";
import { test } from "node:test";
import { noLicenceText } from "./orderText";

test("an order that ended never promises a licence", () => {
  for (const status of ["refunded", "cancelled", "failed"]) assert.doesNotMatch(noLicenceText(status, "unfulfilled"), /will appear/, status);
  assert.match(noLicenceText("refunded", "fulfilled"), /refunded/);
  assert.match(noLicenceText("cancelled", "unfulfilled"), /cancelled/);
  assert.match(noLicenceText("failed", "unfulfilled"), /Payment/);
});

test("an open order says what is happening, and a failed fulfilment says we are on it", () => {
  assert.match(noLicenceText("pending", "unfulfilled"), /will appear/);
  assert.match(noLicenceText("paid", "failed"), /looking into it/);
  assert.match(noLicenceText("processing", "failed"), /looking into it/);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assignLicences, availableCount, fulfilLines, invalidateLicence, LicenceError, markDelivered, releaseExpired, reserveLicences, revokeLicence, stockLicence, type LicenceRecord,
} from "./licence";
import { decryptSecret } from "./security";
import { NOW, TEST_KEY } from "./testkit";

// The keys below are obviously synthetic test strings, not licence keys of any product.
const stock = (records: LicenceRecord[], id: string, key: string, variantId = "var-1") => stockLicence(records, { id, variantId, plaintextKey: key }, TEST_KEY);
const stocked = (n: number, variantId = "var-1") => Array.from({ length: n }, (_, i) => i).reduce<LicenceRecord[]>((r, i) => stock(r, `L${i}`, `TEST-KEY-${variantId}-${i}`, variantId), []);
const MIN = 60_000;

test("the inventory starts empty: nothing is available until a supplied key is stocked", () => {
  assert.equal(availableCount([], "var-1", NOW), 0);
  assert.throws(() => reserveLicences([], [{ orderItemId: "i1", variantId: "var-1", quantity: 1 }], NOW, MIN), (e: unknown) => e instanceof LicenceError && e.code === "insufficient_stock");
});

test("a stocked key is stored encrypted, fingerprinted, and available; the plaintext is not kept", () => {
  const [r] = stock([], "L1", "TEST-KEY-ABC");
  assert.equal(r.status, "available");
  assert.ok(!JSON.stringify(r).includes("TEST-KEY-ABC"));
  assert.equal(decryptSecret(r.keyCiphertext, TEST_KEY), "TEST-KEY-ABC");
  assert.match(r.keyFingerprint, /^[0-9a-f]{64}$/);
});

test("the same key cannot be stocked twice, whatever its whitespace or unicode form; empty keys are refused", () => {
  const one = stock([], "L1", "TEST-KEY-ABC");
  for (const dup of ["TEST-KEY-ABC", "  TEST-KEY-ABC\n", "TEST-KEY-ABC"]) assert.throws(() => stock(one, "L2", dup), (e: unknown) => e instanceof LicenceError && e.code === "duplicate_key");
  assert.throws(() => stock([], "L1", "   "), (e: unknown) => e instanceof LicenceError && e.code === "empty_key");
  assert.equal(stock(one, "L2", "TEST-KEY-DEF").length, 2);
});

test("reserve -> assign -> deliver, with the right states at every step", () => {
  let r = stocked(3);
  r = reserveLicences(r, [{ orderItemId: "i1", variantId: "var-1", quantity: 2 }], NOW, 15 * MIN);
  assert.deepEqual(r.map((x) => x.status), ["reserved", "reserved", "available"]);
  assert.equal(availableCount(r, "var-1", NOW), 1);
  r = assignLicences(r, "i1", NOW);
  assert.deepEqual(r.map((x) => x.status), ["assigned", "assigned", "available"]);
  r = markDelivered(r, "i1", NOW);
  assert.deepEqual(r.map((x) => x.status), ["delivered", "delivered", "available"]);
  assert.equal(r[0].deliveredAt?.getTime(), NOW.getTime());
});

test("a key is never assigned twice: assigned keys are not reservable, and an item cannot be assigned again", () => {
  let r = stocked(1);
  r = fulfilLines(r, [{ orderItemId: "i1", variantId: "var-1", quantity: 1 }], NOW);
  assert.throws(() => reserveLicences(r, [{ orderItemId: "i2", variantId: "var-1", quantity: 1 }], NOW, MIN), (e: unknown) => e instanceof LicenceError && e.code === "insufficient_stock");
  assert.throws(() => assignLicences(r, "i1", NOW), (e: unknown) => e instanceof LicenceError && e.code === "already_assigned");
  assert.equal(new Set(r.filter((x) => x.orderItemId).map((x) => x.id)).size, 1);
});

test("reservation is all or nothing across lines, and shortage never invents a key", () => {
  const r = [...stocked(1, "var-1"), ...stocked(1, "var-2")];
  const before = JSON.stringify(r);
  assert.throws(() => reserveLicences(r, [{ orderItemId: "i1", variantId: "var-1", quantity: 1 }, { orderItemId: "i2", variantId: "var-2", quantity: 2 }], NOW, MIN), (e: unknown) => e instanceof LicenceError && e.code === "insufficient_stock");
  assert.equal(JSON.stringify(r), before); // nothing was reserved or created
  assert.throws(() => fulfilLines(r, [{ orderItemId: "i1", variantId: "var-1", quantity: 5 }], NOW), LicenceError);
});

test("two lines for the same variant cannot take the same key", () => {
  const r = fulfilLines(stocked(2), [{ orderItemId: "i1", variantId: "var-1", quantity: 1 }, { orderItemId: "i2", variantId: "var-1", quantity: 1 }], NOW);
  assert.deepEqual([...new Set(r.map((x) => x.orderItemId))].sort(), ["i1", "i2"]);
});

test("a lapsed reservation returns to the pool and cannot be assigned", () => {
  let r = stocked(1);
  r = reserveLicences(r, [{ orderItemId: "i1", variantId: "var-1", quantity: 1 }], NOW, MIN);
  const later = new Date(NOW.getTime() + 2 * MIN);
  assert.equal(availableCount(r, "var-1", NOW), 0);
  assert.equal(availableCount(r, "var-1", later), 1);
  assert.throws(() => assignLicences(r, "i1", later), (e: unknown) => e instanceof LicenceError && e.code === "reservation_expired");
  assert.deepEqual(releaseExpired(r, later)[0], { ...r[0], status: "available", reservedUntil: null, orderItemId: null });
  const retaken = reserveLicences(r, [{ orderItemId: "i2", variantId: "var-1", quantity: 1 }], later, MIN);
  assert.equal(retaken[0].orderItemId, "i2");
});

test("assign needs a reservation; delivery needs an assignment; revoked and invalid keys are out for good", () => {
  const r = stocked(1);
  assert.throws(() => assignLicences(r, "nobody", NOW), (e: unknown) => e instanceof LicenceError && e.code === "no_reservation");
  assert.throws(() => markDelivered(r, "nobody", NOW), (e: unknown) => e instanceof LicenceError && e.code === "not_found");
  const done = markDelivered(fulfilLines(r, [{ orderItemId: "i1", variantId: "var-1", quantity: 1 }], NOW), "i1", NOW);
  const revoked = revokeLicence(done, "L0");
  assert.equal(revoked[0].status, "revoked");
  assert.throws(() => reserveLicences(revoked, [{ orderItemId: "i2", variantId: "var-1", quantity: 1 }], NOW, MIN), LicenceError);
  assert.equal(availableCount(invalidateLicence(stocked(1), "L0"), "var-1", NOW), 0);
  assert.throws(() => invalidateLicence(revoked, "L0"), /cannot go from "revoked"/);
  assert.throws(() => revokeLicence(stocked(1), "L0"), /cannot go from "available" to "revoked"/);
});

test("inputs are not mutated", () => {
  const r = stocked(2);
  const snapshot = JSON.stringify(r);
  reserveLicences(r, [{ orderItemId: "i1", variantId: "var-1", quantity: 1 }], NOW, MIN);
  assert.equal(JSON.stringify(r), snapshot);
});

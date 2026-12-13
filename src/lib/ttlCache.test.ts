import assert from "node:assert/strict";
import { test } from "node:test";
import { TtlCache } from "./ttlCache";

test("an entry is returned until its time-to-live passes, then gone", () => {
  let t = 1000;
  const c = new TtlCache<boolean>(500, 10, () => t);
  c.set("a", true);
  assert.equal(c.get("a"), true);
  t += 499;
  assert.equal(c.get("a"), true);
  t += 1;
  assert.equal(c.get("a"), undefined, "expired exactly at the TTL");
  assert.equal(c.size, 0, "an expired entry is dropped when read");
});

test("the size cap evicts the oldest insertion, and re-setting a key refreshes it", () => {
  const c = new TtlCache<number>(10_000, 3);
  c.set("a", 1); c.set("b", 2); c.set("c", 3);
  c.set("a", 10); // a is now the newest
  c.set("d", 4); // evicts b, the oldest
  assert.equal(c.get("b"), undefined);
  assert.equal(c.get("a"), 10);
  assert.equal(c.get("c"), 3);
  assert.equal(c.get("d"), 4);
  assert.equal(c.size, 3);
});

test("a false value is a hit, not a miss", () => {
  const c = new TtlCache<boolean>(1000, 2);
  c.set("x", false);
  assert.equal(c.get("x"), false);
});

test("invalid settings are refused", () => {
  assert.throws(() => new TtlCache(0, 5));
  assert.throws(() => new TtlCache(5, 0));
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyExpiry, DEFAULT_EXPIRY_WARNING_DAYS, expiryCutoff, isValidWarningDays, MAX_EXPIRY_WARNING_DAYS, MIN_EXPIRY_WARNING_DAYS } from "./expiryWindow";

const NOW = new Date("2030-01-15T10:00:00.000Z");
const plus = (ms: number) => new Date(NOW.getTime() + ms);
const DAY = 86_400_000;

test("the cutoff is exactly now plus the warning days, in UTC, regardless of local time zone or daylight saving", () => {
  assert.equal(expiryCutoff(NOW, 30).toISOString(), "2030-02-14T10:00:00.000Z");
  assert.equal(expiryCutoff(new Date("2030-03-09T10:00:00.000Z"), 1).toISOString(), "2030-03-10T10:00:00.000Z");
  assert.equal(expiryCutoff(NOW, 365).toISOString(), "2031-01-15T10:00:00.000Z");
});

test("a key with no recorded expiry is never classified: no date is ever invented", () => {
  assert.equal(classifyExpiry(null, NOW, 30), "none");
  assert.equal(classifyExpiry(null, NOW, 365), "none");
});

test("classification and its boundaries: the instant itself is expired; the cutoff itself is expiring; a millisecond beyond is later", () => {
  assert.equal(classifyExpiry(plus(-1), NOW, 30), "expired");
  assert.equal(classifyExpiry(NOW, NOW, 30), "expired");
  assert.equal(classifyExpiry(plus(1), NOW, 30), "expiring");
  assert.equal(classifyExpiry(plus(30 * DAY), NOW, 30), "expiring");
  assert.equal(classifyExpiry(plus(30 * DAY + 1), NOW, 30), "later");
  assert.equal(classifyExpiry(plus(30 * DAY + 1), NOW, 31), "expiring");
});

test("the warning period accepts whole days from 1 to 365 only", () => {
  assert.equal(DEFAULT_EXPIRY_WARNING_DAYS, 30);
  for (const ok of [MIN_EXPIRY_WARNING_DAYS, 7, 30, MAX_EXPIRY_WARNING_DAYS]) assert.equal(isValidWarningDays(ok), true, String(ok));
  for (const bad of [0, -1, 366, 1.5, NaN, Infinity, "30", null, undefined, {}]) assert.equal(isValidWarningDays(bad), false, String(bad));
});

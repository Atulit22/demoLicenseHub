import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { cadenceMinutes, firingMinutes } from "./cronCadence";
import { everyText, JOB_INTERVAL_MINUTES } from "./schedule";
import { STALE_FACTOR } from "./jobHeartbeat";

const crons = () =>
  Object.fromEntries(
    readdirSync("netlify/functions").filter((f) => f.endsWith(".mts")).map((f) => {
      const text = readFileSync(join("netlify/functions", f), "utf8");
      return [/runScheduled\("([A-Za-z]+)"\)/.exec(text)![1], /schedule: "([^"]+)"/.exec(text)![1]];
    }),
  ) as Record<string, string>;

test("cron reading: step, list and single forms; uneven or unsupported expressions are refused, never guessed", () => {
  assert.deepEqual(firingMinutes("*/15 * * * *"), [0, 15, 30, 45]);
  assert.equal(cadenceMinutes("*/5 * * * *"), 5);
  assert.equal(cadenceMinutes("3,13,23,33,43,53 * * * *"), 10);
  assert.equal(cadenceMinutes("22 * * * *"), 60);
  assert.throws(() => cadenceMinutes("0,10,15 * * * *"), /uneven/);
  assert.throws(() => cadenceMinutes("0 */2 * * *"), /unsupported/);
  assert.throws(() => cadenceMinutes("61 * * * *"), /bad minutes/);
  assert.throws(() => cadenceMinutes("5,5 * * * *"), /bad minutes/);
});

test("no two scheduled functions fire in the same minute of the hour (no simultaneous cold starts competing for the small connection pool)", () => {
  const owner = new Map<number, string>();
  for (const [job, cron] of Object.entries(crons())) {
    for (const minute of firingMinutes(cron)) {
      assert.equal(owner.get(minute), undefined, `minute ${minute}: ${job} collides with ${owner.get(minute)}`);
      owner.set(minute, job);
    }
  }
});

// The business rules a schedule must keep. Loosening one of these needs a reason in docs/NETLIFY.md ("Scheduling").
const MIN_HOLD_MINUTES = 30; // the shortest PAYMENT_HOLD_MINUTES the configuration accepts (docs/JOBS.md)
test("business bounds: email delivery, hold housekeeping, payment safety net, reconciliation and alerts stay within their limits", () => {
  const i = JOB_INTERVAL_MINUTES;
  assert.ok(i.sendEmails <= 5, "a receipt or licence-ready email may wait at most one interval");
  assert.ok(i.releaseExpiredReservations <= MIN_HOLD_MINUTES / 2, "a lapsed hold may linger at most half the shortest hold");
  assert.ok(i.settleStalePayments <= 15, "a payment the webhook missed is looked at within 10 minutes of grace plus one interval");
  assert.ok(i.reconcilePayments <= 60 && i.checkIntegrity <= 60, "reconciliation and the integrity check run at least hourly");
  assert.ok(i.alertOperators <= 30, "low-stock and new-ticket alerts reach the operators within half an hour");
});

test("the stale-job alarm still fires within a working day for every watched job, and the registry text follows the interval", () => {
  for (const [job, minutes] of Object.entries(JOB_INTERVAL_MINUTES)) assert.ok(minutes * STALE_FACTOR <= 5 * 60, `${job}: the alarm would take ${minutes * STALE_FACTOR} minutes`);
  assert.equal(everyText(1), "every minute");
  assert.equal(everyText(60), "every hour");
  assert.equal(everyText(10), "every 10 minutes");
});

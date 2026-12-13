import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { poolSettings } from "../db/prisma";
import { siteOrigin, triggerJob } from "./netlifyTrigger";
import { cadenceMinutes } from "./cronCadence";
import { everyText, JOB_INTERVAL_MINUTES, type ScheduledJobName } from "./schedule";

const ENV = { NEXT_PUBLIC_SITE_URL: "https://shop.example.com/", JOBS_SECRET: "s".repeat(40) };
const ok = (status = 200, body = '{"status":"succeeded"}') => (async () => new Response(body, { status })) as typeof fetch;

test("siteOrigin: https only (http only for localhost), falls back to Netlify's URL, never a path", () => {
  assert.equal(siteOrigin(ENV), "https://shop.example.com");
  assert.equal(siteOrigin({ URL: "https://x.netlify.app" }), "https://x.netlify.app");
  assert.equal(siteOrigin({ NEXT_PUBLIC_SITE_URL: "http://shop.example.com" }), null);
  assert.equal(siteOrigin({ NEXT_PUBLIC_SITE_URL: "http://localhost:3000" }), "http://localhost:3000");
  assert.equal(siteOrigin({}), null);
  assert.equal(siteOrigin({ NEXT_PUBLIC_SITE_URL: "not a url" }), null);
});

test("triggerJob sends POST + bearer secret to /api/internal/jobs/<name> and refuses redirects", async () => {
  let seen: { url: string; init: RequestInit } | undefined;
  const f = (async (url: string, init: RequestInit) => ((seen = { url, init }), new Response("{}", { status: 200 }))) as unknown as typeof fetch;
  const r = await triggerJob("sendEmails", ENV, f);
  assert.equal(r.ok, true);
  assert.equal(seen?.url, "https://shop.example.com/api/internal/jobs/sendEmails");
  assert.equal(seen?.init.method, "POST");
  assert.equal((seen?.init.headers as Record<string, string>).Authorization, `Bearer ${ENV.JOBS_SECRET}`);
  assert.equal(seen?.init.redirect, "error");
});

test("triggerJob fails (not silently succeeds) on 401, 500, no secret, no site URL, a bad name and a network error", async () => {
  assert.equal((await triggerJob("sendEmails", ENV, ok(401))).ok, false);
  assert.equal((await triggerJob("sendEmails", ENV, ok(500))).ok, false);
  assert.equal((await triggerJob("sendEmails", { ...ENV, JOBS_SECRET: "" }, ok())).ok, false);
  assert.equal((await triggerJob("sendEmails", { JOBS_SECRET: ENV.JOBS_SECRET }, ok())).ok, false);
  assert.equal((await triggerJob("../x", ENV, ok())).ok, false);
  const boom = (async () => { throw new TypeError("fetch failed https://shop.example.com secret"); }) as typeof fetch;
  const r = await triggerJob("sendEmails", ENV, boom);
  assert.equal(r.ok, false);
  assert.ok(!JSON.stringify(r).includes(ENV.JOBS_SECRET));
});

test("a job answered 'skipped' (overlap guard) is a success", async () => {
  assert.equal((await triggerJob("sendEmails", ENV, ok(200, '{"status":"skipped"}'))).ok, true);
});

test("poolSettings: unchanged locally, small pool on a serverless host, override honoured, junk ignored", () => {
  assert.deepEqual(poolSettings({}), {});
  assert.deepEqual(poolSettings({ NETLIFY: "true" }), { max: 3, idleTimeoutMillis: 10_000 });
  assert.deepEqual(poolSettings({ AWS_LAMBDA_FUNCTION_NAME: "x", DATABASE_POOL_MAX: "2" }), { max: 2, idleTimeoutMillis: 10_000 });
  assert.deepEqual(poolSettings({ DATABASE_POOL_MAX: "5" }), { max: 5 });
  assert.deepEqual(poolSettings({ DATABASE_POOL_MAX: "0" }), {});
  assert.deepEqual(poolSettings({ DATABASE_POOL_MAX: "abc", NETLIFY: "true" }), { max: 3, idleTimeoutMillis: 10_000 });
});

test("every scheduled function calls a registered job, on the cadence src/server/jobs/schedule.ts states", () => {
  const registry = [...readFileSync("src/server/jobs/index.ts", "utf8").matchAll(/^\s{4}name: "([A-Za-z]+)",/gm)].map((m) => m[1]);
  const files = readdirSync("netlify/functions").filter((f) => f.endsWith(".mts"));
  const seen: string[] = [];
  for (const f of files) {
    const text = readFileSync(join("netlify/functions", f), "utf8");
    const job = /runScheduled\("([A-Za-z]+)"\)/.exec(text)?.[1];
    const cron = /schedule: "([^"]+)"/.exec(text)?.[1];
    assert.ok(job && registry.includes(job), `${f}: "${job}" is not a registered job`);
    assert.ok(cron, `${f}: no schedule`);
    assert.equal(cadenceMinutes(cron), JOB_INTERVAL_MINUTES[job as ScheduledJobName], `${f}: ${cron} does not fire ${everyText(JOB_INTERVAL_MINUTES[job as ScheduledJobName])}`);
    seen.push(job);
  }
  assert.deepEqual(seen.sort(), Object.keys(JOB_INTERVAL_MINUTES).sort());
  assert.deepEqual(registry.slice().sort(), Object.keys(JOB_INTERVAL_MINUTES).sort(), "every registered job has an interval and a scheduled function");
});

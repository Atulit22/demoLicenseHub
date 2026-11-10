import assert from "node:assert/strict";
import { test } from "node:test";
import { GET, POST } from "./route";

// The GET export exists for Vercel Cron. It must be exactly as closed as POST: these cases are all answered before any
// database access, so no database is needed here (the job runs themselves are covered by src/server/jobs/jobs.integration.ts).
const URL = "https://shop.example.com/api/internal/jobs/sendEmails";
const ctx = { params: Promise.resolve({ name: "sendEmails" }) };
const SECRET = "s".repeat(40);

async function withSecret<T>(value: string | undefined, fn: () => Promise<T>): Promise<T> {
  const before = process.env.JOBS_SECRET;
  if (value === undefined) delete process.env.JOBS_SECRET;
  else process.env.JOBS_SECRET = value;
  try {
    return await fn();
  } finally {
    if (before === undefined) delete process.env.JOBS_SECRET;
    else process.env.JOBS_SECRET = before;
  }
}

test("GET (Vercel Cron) answers 503 when no jobs secret is configured, like POST", async () => {
  await withSecret(undefined, async () => {
    for (const handler of [GET, POST]) {
      const res = await handler(new Request(URL, { method: handler === GET ? "GET" : "POST", headers: { authorization: `Bearer ${SECRET}` } }), ctx);
      assert.equal(res.status, 503);
    }
  });
});

test("GET refuses a missing or wrong bearer secret with 401, like POST", async () => {
  await withSecret(SECRET, async () => {
    for (const handler of [GET, POST]) {
      const method = handler === GET ? "GET" : "POST";
      assert.equal((await handler(new Request(URL, { method }), ctx)).status, 401);
      assert.equal((await handler(new Request(URL, { method, headers: { authorization: `Bearer ${"x".repeat(40)}` } }), ctx)).status, 401);
    }
  });
});

test("GET with the right secret reaches the job dispatcher (an unknown job is its 404)", async () => {
  // The route creates its (lazy) database client before dispatching; an unreachable URL proves no query is made for an unknown job.
  const before = process.env.DATABASE_URL;
  process.env.DATABASE_URL ??= "postgresql://unused:unused@127.0.0.1:1/unused";
  try {
    await withSecret(SECRET, async () => {
      const res = await GET(new Request(URL, { method: "GET", headers: { authorization: `Bearer ${SECRET}` } }), { params: Promise.resolve({ name: "noSuchJob" }) });
      assert.equal(res.status, 404);
      assert.equal(((await res.json()) as { error: { code: string } }).error.code, "unknown_job");
    });
  } finally {
    if (before === undefined) delete process.env.DATABASE_URL;
  }
});

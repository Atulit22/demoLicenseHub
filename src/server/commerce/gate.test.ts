// Request-gate behaviour that needs no database: cross-site refusal (audit A2), the streamed body cap (S6), and the absence of any CORS
// or SameSite=None configuration that would silently open the read endpoints.

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { crossSiteRequest, readJson, route } from "./http";

const SITE = "https://shop.example.test";
const env = { NEXT_PUBLIC_SITE_URL: SITE };
const open = () => route({ method: "GET", auth: "none", commerce: "open", run: async () => Response.json({ ok: true }) }, { env, authenticate: async () => null, db: async () => ({}) as never });
const get = (headers: Record<string, string> = {}) => new Request(`${SITE}/api/x`, { headers });

test("a read that a browser says another site started is refused; same-origin, same-site, user-initiated and non-browser reads are not", async () => {
  const handler = open();
  const refused = await handler(get({ "sec-fetch-site": "cross-site" }));
  assert.equal(refused.status, 403);
  assert.equal(((await refused.json()) as { error: { code: string } }).error.code, "cross_site_not_allowed");
  for (const v of ["same-origin", "same-site", "none", ""]) {
    assert.equal((await handler(get(v ? { "sec-fetch-site": v } : {}))).status, 200, `sec-fetch-site: ${JSON.stringify(v)}`);
  }
  assert.equal(crossSiteRequest(get()), false);
  assert.equal(crossSiteRequest(get({ "sec-fetch-site": " Cross-Site " })), true, "case and whitespace do not get around it");
});

test("a mutating request is refused cross-site before the body is looked at", async () => {
  const handler = route({ method: "POST", auth: "none", commerce: "open", parse: () => ({ ok: true, value: undefined }), run: async () => Response.json({}) }, { env, authenticate: async () => null, db: async () => ({}) as never });
  const res = await handler(new Request(`${SITE}/api/x`, { method: "POST", headers: { "sec-fetch-site": "cross-site", origin: SITE, "content-type": "application/json" }, body: "{}" }));
  assert.equal(res.status, 403);
});

test("a scheduler call (internal jobs route) is not subject to the browser header check", async () => {
  const secret = "s".repeat(40);
  const handler = route({ method: "POST", auth: "none", commerce: "open", internal: "jobs", run: async () => Response.json({ ran: true }) }, { env: { ...env, JOBS_SECRET: secret }, authenticate: async () => null, db: async () => ({}) as never });
  const res = await handler(new Request(`${SITE}/api/jobs/x`, { method: "POST", headers: { "sec-fetch-site": "cross-site", authorization: `Bearer ${secret}` } }));
  assert.equal(res.status, 200);
});

// ---------- body cap ----------

/** A request whose body is a stream that reports how many bytes the server pulled from it. */
function streamed(totalBytes: number, chunk = 1024, declare?: string) {
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= totalBytes) return controller.close();
      const n = Math.min(chunk, totalBytes - sent);
      sent += n;
      controller.enqueue(new Uint8Array(n).fill(0x20)); // spaces are valid JSON whitespace, so only the size can refuse it
    },
  });
  const request = new Request(`${SITE}/api/x`, { method: "POST", headers: { "content-type": "application/json", ...(declare ? { "content-length": declare } : {}) }, body, duplex: "half" } as RequestInit);
  return { request, pulled: () => sent };
}

test("a declared oversize body is refused before any of it is read", async () => {
  const { request, pulled } = streamed(10 * 1024 * 1024, 1024, String(10 * 1024 * 1024));
  await new Promise((resolve) => setTimeout(resolve, 20)); // a stream pulls its first chunk by itself once created, before the server sees it
  const before = pulled();
  const r = await readJson(request, 16 * 1024);
  assert.equal(r.ok, false);
  assert.equal(pulled(), before, "the server pulled nothing from the stream");
});

test("an oversize body with no (or a false) Content-Length is abandoned near the cap, not buffered", async () => {
  const { request, pulled } = streamed(50 * 1024 * 1024, 4096);
  const r = await readJson(request, 16 * 1024);
  assert.equal(r.ok, false);
  assert.ok(pulled() < 1024 * 1024, `about the cap was read (${pulled()} bytes), not 50 MB`);
});

test("a body within the cap still parses, and a wrong type or broken JSON is still refused", async () => {
  const ok = await readJson(new Request(`${SITE}/x`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ a: 1 }) }), 16 * 1024);
  assert.deepEqual(ok, { ok: true, value: { a: 1 } });
  const wrongType = await readJson(new Request(`${SITE}/x`, { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" }), 16 * 1024);
  assert.equal(wrongType.ok, false);
  const broken = await readJson(new Request(`${SITE}/x`, { method: "POST", headers: { "content-type": "application/json" }, body: "{nope" }), 16 * 1024);
  assert.equal(broken.ok, false);
});

// ---------- CORS / cookie guard ----------

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? sourceFiles(p) : /\.(ts|tsx|mts)$/.test(n) && !/\.(test|integration)\.ts$/.test(n) ? [p] : [];
  });
}

test("no source file sets a CORS header or a SameSite=None cookie (the read endpoints rely on both being absent)", () => {
  for (const file of [...sourceFiles(join(process.cwd(), "src")), join(process.cwd(), "next.config.ts")]) {
    const text = readFileSync(file, "utf8");
    assert.equal(/access-control-allow-(origin|credentials)/i.test(text), false, `${file} sets a CORS header`);
    assert.equal(/samesite\s*=\s*none/i.test(text), false, `${file} issues a SameSite=None cookie`);
  }
});

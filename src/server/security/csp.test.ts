import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCspReportHandler, CSP_REPORT_MAX_BYTES } from "../services/cspReport";
import { readCappedText } from "./body";
import { createReportBudget, cspDirectives, cspHeaderValue, parseCspReports } from "./csp";

test("production policy: same-origin scripts and connections, no eval, no plugins, no framing, no foreign forms; reports to /api/csp-report", () => {
  const d = cspDirectives({ dev: false, reportUri: "/api/csp-report" });
  assert.deepEqual(d["script-src"], ["'self'", "'unsafe-inline'"]);
  assert.equal(d["script-src"].includes("'unsafe-eval'"), false);
  assert.deepEqual(d["connect-src"], ["'self'"]);
  assert.deepEqual([d["object-src"], d["frame-ancestors"], d["base-uri"], d["form-action"]], [["'none'"], ["'none'"], ["'self'"], ["'self'"]]);
  const header = cspHeaderValue({ dev: false });
  assert.match(header, /report-uri \/api\/csp-report/);
  assert.match(header, /report-to csp/);
  assert.equal(/\*/.test(header), false, "no wildcard source anywhere");
  assert.equal(/https?:\/\/[a-z]/i.test(header), false, "no third-party origin is allowed");
});

test("checkout policy (PayPal offered): PayPal's SDK origins for scripts, frames and connections, nothing else widened", () => {
  const base = cspDirectives({ dev: false });
  const d = cspDirectives({ dev: false, paypal: true });
  for (const k of ["script-src", "connect-src", "frame-src"]) for (const o of ["https://www.paypal.com", "https://*.paypal.com", "https://*.paypalobjects.com"]) assert.ok(d[k].includes(o), `${k} ${o}`);
  for (const k of ["default-src", "style-src", "img-src", "font-src", "object-src", "base-uri", "frame-ancestors", "form-action"]) assert.deepEqual(d[k], base[k], k);
  assert.equal(d["script-src"].includes("'unsafe-eval'"), false);
  assert.equal(base["frame-src"], undefined, "the site-wide policy allows no frame source beyond default-src 'self'");
});

test("development policy adds only what hot reload needs", () => {
  const dev = cspDirectives({ dev: true });
  assert.ok(dev["script-src"].includes("'unsafe-eval'"));
  assert.ok(dev["connect-src"].includes("ws:"));
});

test("reports are sanitised: no query, fragment or path of a blocked URL; page path only; both report formats", () => {
  const legacy = parseCspReports({
    "csp-report": { "document-uri": "https://shop.test/reset-password?token=SECRET#frag", "effective-directive": "script-src-elem", "blocked-uri": "https://evil.test/x.js?leak=SECRET", "source-file": "https://shop.test/_next/a.js?v=1", "line-number": 12, disposition: "report" },
  });
  assert.deepEqual(legacy, [{ directive: "script-src-elem", blocked: "https://evil.test", page: "/reset-password", source: "https://shop.test/_next/a.js", line: 12, disposition: "report" }]);
  assert.equal(JSON.stringify(legacy).includes("SECRET"), false);
  const modern = parseCspReports([{ type: "csp-violation", body: { documentURL: "https://shop.test/a?b=c", effectiveDirective: "img-src", blockedURL: "data:image/png;base64,AAAA" } }, { type: "deprecation", body: {} }]);
  assert.deepEqual(modern.map((m) => [m.directive, m.blocked, m.page]), [["img-src", "data", "/a"]]);
  assert.equal(parseCspReports({ "csp-report": { "blocked-uri": "inline", "effective-directive": "script-src" } })[0].blocked, "inline");
  assert.deepEqual(parseCspReports("junk"), []);
  assert.deepEqual(parseCspReports({ nothing: 1 }), []);
  assert.equal(parseCspReports(Array.from({ length: 50 }, () => ({ type: "csp-violation", body: {} }))).length, 20, "at most 20 per body");
});

test("the report budget caps logged reports per minute and counts the dropped ones", () => {
  let now = 0;
  const b = createReportBudget(3, () => now);
  assert.deepEqual(b.take(2), { allowed: 2, droppedSoFar: 0 });
  assert.deepEqual(b.take(2), { allowed: 1, droppedSoFar: 1 });
  now = 61_000;
  assert.deepEqual(b.take(1), { allowed: 1, droppedSoFar: 1 });
});

const streamOf = (chunks: string[]) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      for (const s of chunks) c.enqueue(new TextEncoder().encode(s));
      c.close();
    },
  });

test("readCappedText: refuses a declared oversize before reading, stops a stream that passes the cap, counts bytes not characters", async () => {
  assert.deepEqual(await readCappedText(new Request("https://x.test/", { method: "POST", body: "abc" }), 10), { ok: true, text: "abc" });
  assert.deepEqual(await readCappedText(new Request("https://x.test/", { method: "POST", body: "x".repeat(11) }), 10), { ok: false, reason: "too_large" });
  // no Content-Length (a stream): cut off as soon as it passes the cap
  const streamed = new Request("https://x.test/", { method: "POST", body: streamOf(["12345", "67890", "1"]), duplex: "half" } as RequestInit);
  assert.deepEqual(await readCappedText(streamed, 10), { ok: false, reason: "too_large" });
  // "é" is 2 bytes: 6 of them are 12 bytes, over a 10-byte cap although only 6 characters
  assert.deepEqual(await readCappedText(new Request("https://x.test/", { method: "POST", body: "éééééé" }), 10), { ok: false, reason: "too_large" });
  assert.deepEqual(await readCappedText(new Request("https://x.test/", { method: "POST", body: "éé" }), 10), { ok: true, text: "éé" });
});

test("the report endpoint logs sanitised violations, answers 204, refuses oversize and junk, never logs a token", async () => {
  const lines: [string, string, Record<string, unknown>][] = [];
  const post = buildCspReportHandler({ log: ((level: string, event: string, data: Record<string, unknown>) => void lines.push([level, event, data])) as never, budget: createReportBudget(100) });
  const send = (body: string) => post(new Request("https://shop.test/api/csp-report", { method: "POST", headers: { "content-type": "application/csp-report" }, body }));
  const ok = await send(JSON.stringify({ "csp-report": { "document-uri": "https://shop.test/verify-email?token=SECRET", "effective-directive": "script-src", "blocked-uri": "inline" } }));
  assert.equal(ok.status, 204);
  assert.deepEqual(lines.map((l) => l[1]), ["csp.violation"]);
  assert.equal(JSON.stringify(lines).includes("SECRET"), false);
  assert.equal((await send("not json")).status, 400);
  assert.equal((await send("x".repeat(CSP_REPORT_MAX_BYTES + 1))).status, 413);
});

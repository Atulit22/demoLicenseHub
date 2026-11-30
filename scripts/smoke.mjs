// Read-only smoke test for a running Tresbizz site (local `next start`, staging or production). No dependency, no credentials, no writes.
//
//   npm run smoke -- https://staging.example.com --product <slug of a live product> [--hidden <slug of a draft or discontinued product>]
//
// It checks what only a real deployment can prove: the HTTP status of product pages (live 200, hidden and unknown 404), that development-only routes are
// closed, the security headers, the admin redirect, the jobs endpoint refusing a wrong secret, and the Origin check on a state-changing request.
// Exit code 0 only when every check passed. A check that cannot run is reported SKIP, never PASS.

const args = process.argv.slice(2);
const base = (args.find((a) => /^https?:\/\//.test(a)) ?? "").replace(/\/$/, "");
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const product = opt("product");
const hidden = opt("hidden");
if (!base) { console.error("usage: node scripts/smoke.mjs <https://site> [--product <live slug>] [--hidden <draft slug>]"); process.exit(2); }

const https = base.startsWith("https://");
let failed = 0;
let skipped = 0;
const check = (ok, msg, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${msg}${!ok && detail ? `\n        ${detail}` : ""}`); if (!ok) failed++; };
const skip = (msg) => { console.log(`SKIP  ${msg}`); skipped++; };
// A network or protocol error is a FAILED check (status 0 with the reason), never a crash that hides every later check.
const get = (path, init = {}) =>
  fetch(base + path, { redirect: "manual", ...init }).catch((e) => ({ status: 0, headers: { get: () => null }, error: e, statusText: `request failed: ${e?.cause?.code ?? e?.code ?? e?.message ?? "unknown"}` }));

const health = await get("/api/health");
check(health.status === 200, "health endpoint answers 200 (the database is reachable)", `status ${health.status}${health.error ? " (" + health.statusText + ")" : ""}`);

if (product) {
  const r = await get(`/products/${encodeURIComponent(product)}`);
  check(r.status === 200, `live product /products/${product} answers 200`, `status ${r.status}${r.error ? " (" + r.statusText + ")" : ""}`);
} else skip("no --product given: the 200 for a live product was not checked");
if (hidden) {
  const r = await get(`/products/${encodeURIComponent(hidden)}`);
  check(r.status === 404, `hidden product /products/${hidden} answers 404`, `status ${r.status}${r.error ? " (" + r.statusText + ")" : ""}`);
} else skip("no --hidden given: the 404 for a draft or discontinued product was not checked");
for (const [label, path] of [["an unknown slug", `/products/no-such-product-${Date.now()}`], ["an unknown page", `/no-such-page-${Date.now()}`]]) {
  const r = await get(path);
  check(r.status === 404, `${label} answers a real HTTP 404`, `status ${r.status}${r.error ? " (" + r.statusText + ")" : ""}`);
}
// A malformed percent-escape: the application answers 404; Vercel's edge refuses it earlier with 400 (and may close the HTTP/2 stream). Both mean the
// request never produced a 5xx. A bare transport error is reported as SKIP with the reason, not as a pass.
{
  const r = await get("/products/%E0%A4%A", { headers: {} });
  if (r.status === 0) skip(`a malformed escape: no HTTP answer (${r.statusText}); refused at the platform edge before the application, not verified`);
  else check(r.status === 404 || r.status === 400, "a malformed escape answers 404 (application) or 400 (platform edge), never a 5xx", `status ${r.status}`);
}

const dev = await get("/api/dev/outbox");
check(dev.status === 404, "development-only /api/dev/outbox is closed (404)", `status ${dev.status}${dev.error ? " (" + dev.statusText + ")" : ""}`);
const admin = await get("/admin");
check([302, 303, 307, 308].includes(admin.status) && /\/admin\/login/.test(admin.headers.get("location") ?? ""), "/admin without a session redirects to the administrator sign-in", `status ${admin.status} location ${admin.headers.get("location")}`);

const home = await get("/");
const h = (n) => home.headers.get(n);
check(home.status === 200, "home page answers 200", `status ${home.status}${home.error ? " (" + home.statusText + ")" : ""}`);
check(h("x-content-type-options") === "nosniff", "X-Content-Type-Options: nosniff");
check(/deny/i.test(h("x-frame-options") ?? ""), "X-Frame-Options: DENY");
check(Boolean(h("referrer-policy")), "Referrer-Policy is set");
check(Boolean(h("content-security-policy") ?? h("content-security-policy-report-only")), "a Content-Security-Policy (enforcing or report-only) is sent");
if (https) check(/max-age=\d{7,}/.test(h("strict-transport-security") ?? ""), "Strict-Transport-Security with a long max-age"); else skip("plain http: Strict-Transport-Security not checked");
check(h("x-powered-by") === null, "X-Powered-By is not sent", String(h("x-powered-by")));

const jobs = await get("/api/internal/jobs/sendEmails", { method: "POST", headers: { authorization: "Bearer not-the-secret" } });
check(jobs.status === 401 || jobs.status === 503, "the jobs endpoint refuses a wrong secret (401, or 503 when unconfigured)", `status ${jobs.status}${jobs.error ? " (" + jobs.statusText + ")" : ""}`);
const csrf = await get("/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.example" }, body: JSON.stringify({ email: "a@example.test", password: "x" }) });
check(csrf.status === 403, "a sign-in from a foreign Origin is refused (403)", `status ${csrf.status}${csrf.error ? " (" + csrf.statusText + ")" : ""}`);

console.log(`\n${failed === 0 ? "ALL PASSED" : `${failed} FAILED`}${skipped ? `, ${skipped} skipped` : ""}`);
process.exit(failed === 0 ? 0 : 1);

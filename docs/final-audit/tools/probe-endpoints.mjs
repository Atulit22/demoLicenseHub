// Live access-control probe for every API endpoint (docs/final-audit/06-api-database-exposure.md). Calls each endpoint
// listed by extract-endpoints.mjs as: anonymous without Origin, anonymous with the site Origin, a freshly registered
// customer, and the local `admin`-role account qa-admin@example.test (password read from the file given as argument 2).
// LOCAL USE ONLY: run against `next start` + `npm run db:dev`; it registers a throw-away customer and sends empty bodies.
import { readFileSync, writeFileSync } from "node:fs";
const [, , staticFile, pwFile, outFile] = process.argv;
const B = "http://localhost:3000", ORIGIN = "http://localhost:3000";
const rows = JSON.parse(readFileSync(staticFile, "utf8"));
const FAKE = "cprobe0000000000000000000";
const pathOf = (p) => p.replace("[...path]", "does-not-exist").replace(/\[\w+\]/g, (m) => (m === "[provider]" ? "fake" : FAKE));
const cookieOf = (res) => (res.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
async function call(method, path, { origin = true, cookie = "", body = "{}" } = {}) {
  const h = { ...(origin ? { Origin: ORIGIN } : {}), ...(cookie ? { Cookie: cookie } : {}) };
  const init = { method, headers: h, redirect: "manual" };
  if (method !== "GET") { h["Content-Type"] = "application/json"; init.body = body; }
  const res = await fetch(B + path, init);
  return res;
}
const reg = await call("POST", "/api/auth/register", { body: JSON.stringify({ email: `probe${Date.now()}@example.test`, name: "Probe Customer", password: "orange river quiet lamp 42" }) });
const customer = cookieOf(reg);
const al = await call("POST", "/api/admin/auth/login", { body: JSON.stringify({ email: "qa-admin@example.test", password: readFileSync(pwFile, "utf8").trim() }) });
const admin = cookieOf(al);
if (!customer || !admin) throw new Error(`sign-in failed ${reg.status} ${al.status}`);
const out = [];
for (const r of rows) {
  const p = pathOf(r.path);
  const isLogout = /logout$/.test(r.path), isLogin = /auth\/login$|register$/.test(r.path);
  const res = {};
  res.anonNoOrigin = (await call(r.method, p, { origin: false })).status;
  res.anon = (await call(r.method, p)).status;
  res.customer = isLogout || isLogin ? "skip" : (await call(r.method, p, { cookie: customer })).status;
  res.admin = isLogout || isLogin ? "skip" : (await call(r.method, p, { cookie: admin })).status;
  out.push({ ...r, ...res });
}
// extra: unsupported methods and HEAD/OPTIONS on a sample
const extra = {};
for (const [m, p] of [["PUT", "/api/customer"], ["PUT", "/api/admin/products"], ["OPTIONS", "/api/auth/login"], ["OPTIONS", "/api/admin/products"], ["HEAD", "/api/admin/products"], ["HEAD", "/api/auth/session"]]) {
  const res = await fetch(B + p, { method: m, headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "POST" } });
  extra[`${m} ${p}`] = { status: res.status, acao: res.headers.get("access-control-allow-origin"), allow: res.headers.get("allow") };
}
// cross-origin GET with a valid cookie: does the server answer with CORS headers?
for (const p of ["/api/auth/session", "/api/customer", "/api/catalogue/lookup?ids=x"]) {
  const res = await fetch(B + p, { headers: { Origin: "https://evil.example", Cookie: customer, "Sec-Fetch-Site": "cross-site" } });
  extra[`cross-site GET ${p}`] = { status: res.status, acao: res.headers.get("access-control-allow-origin"), acac: res.headers.get("access-control-allow-credentials") };
}
// a mutation from a foreign origin with a valid admin cookie
extra["cross-origin admin PATCH"] = { status: (await fetch(B + "/api/admin/publishers/" + FAKE, { method: "PATCH", headers: { Origin: "https://evil.example", Cookie: admin, "Content-Type": "application/json" }, body: "{}" })).status };
// method override and content-type tricks
extra["text/plain POST login (simple CORS request)"] = { status: (await fetch(B + "/api/auth/login", { method: "POST", headers: { Origin: ORIGIN, "Content-Type": "text/plain" }, body: '{"email":"a@b.test","password":"x"}' })).status };
extra["X-HTTP-Method-Override DELETE via POST"] = { status: (await fetch(B + "/api/customer/addresses/" + FAKE, { method: "POST", headers: { Origin: ORIGIN, Cookie: customer, "X-HTTP-Method-Override": "DELETE", "Content-Type": "application/json" }, body: "{}" })).status };
extra["admin cookie on customer API"] = { status: (await fetch(B + "/api/customer", { headers: { Cookie: admin } })).status };
extra["customer reading session"] = await (await fetch(B + "/api/auth/session", { headers: { Cookie: customer } })).json();
extra["customer profile"] = await (await fetch(B + "/api/customer", { headers: { Cookie: customer } })).json();
extra["admin me"] = await (await fetch(B + "/api/admin/me", { headers: { Cookie: admin } })).json();
extra["admin customers list sample keys"] = Object.keys(((await (await fetch(B + "/api/admin/customers", { headers: { Cookie: admin } })).json()).data ?? [])[0] ?? {});
extra["lookup sample keys"] = Object.keys(((await (await fetch(B + "/api/catalogue/lookup?ids=" + encodeURIComponent("x"))).json()).products ?? [])[0] ?? {});
writeFileSync(outFile, JSON.stringify({ endpoints: out, extra }, null, 1));
console.log("probed", out.length);

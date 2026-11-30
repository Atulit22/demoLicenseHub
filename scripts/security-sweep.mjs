// Authorization and CSRF sweep over every API route file (npm run security:sweep). Run it against a DEVELOPMENT server started on a THROW-AWAY database with the
// fixtures loaded (the setup in e2e/README.md: fake payment provider, fixture customer and administrator). It signs in as both fixture accounts and, for every
// route and method, checks that: an anonymous caller is never answered 2xx on a non-public route; a customer session is never allowed on /api/admin; and a
// state-changing request with no Origin or a foreign Origin is refused. "no findings" is the pass condition. It sends harmless empty probes and creates nothing.
// Never point it at staging or production: it uses the fixture passwords.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, sep } from "node:path";
const BASE = process.env.BASE ?? "http://localhost:3217";
if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(BASE)) throw new Error("BASE must be a local development server");
const ROOT = fileURLToPath(new URL("../src/app/api", import.meta.url));
const walk = (d) => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : n === "route.ts" ? [p] : []; });
const routes = walk(ROOT).map((f) => {
  const rel = f.slice(ROOT.length).split(sep).join("/").replace(/\/route\.ts$/, "");
  const src = readFileSync(f, "utf8");
  const methods = [...src.matchAll(/export\s+(?:async\s+function|const)\s+(GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => m[1]);
  return { url: "/api" + rel.replace(/\[\.\.\.path\]/g, "x/y").replace(/\[[^\]]+\]/g, "x"), methods: [...new Set(methods)], rel };
});
const PUBLIC = [/^\/api\/auth\//, /^\/api\/admin\/auth\//, /^\/api\/cart/, /^\/api\/catalogue\//, /^\/api\/commerce\/status/, /^\/api\/csp-report/, /^\/api\/health/, /^\/api\/payments\/webhook/, /^\/api\/internal\/jobs/, /^\/api\/dev\//];
const isPublic = (u) => PUBLIC.some((r) => r.test(u));
const cookieJar = (res) => (res.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
async function login(path, email, password) {
  const r = await fetch(BASE + path, { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ email, password }) });
  const c = cookieJar(r); if (!c) throw new Error(`login failed ${path} ${r.status} ${await r.text()}`); return c;
}
const customer = await login("/api/auth/login", "fixture-customer@example.test", "fixture-customer-dev-password");
const admin = await login("/api/admin/auth/login", "fixture-admin@example.test", "fixture-admin-dev-password");
const call = async (method, url, { cookie, origin = BASE, body } = {}) => {
  const h = { "content-type": "application/json" }; if (cookie) h.cookie = cookie; if (origin) h.origin = origin;
  const r = await fetch(BASE + url, { method, headers: h, body: method === "GET" || method === "HEAD" ? undefined : JSON.stringify(body ?? {}), redirect: "manual" });
  const t = await r.text(); return { status: r.status, text: t };
};
const findings = [];
const flag = (kind, method, url, res, extra = "") => findings.push(`${kind}  ${method} ${url} -> ${res.status} ${extra} ${res.text.slice(0, 110).replace(/\s+/g, " ")}`);
let n = 0;
for (const r of routes) for (const m of r.methods) {
  n++;
  const mut = m !== "GET";
  if (!isPublic(r.url)) {
    const a = await call(m, r.url); if (a.status < 300 || a.status >= 500) flag(a.status >= 500 ? "ANON-5xx" : "ANON-OPEN", m, r.url, a);
    if (r.url.startsWith("/api/admin")) { const c = await call(m, r.url, { cookie: customer }); if (c.status < 400 || c.status >= 500) flag("CUSTOMER-ON-ADMIN", m, r.url, c); }
    else { const c = await call(m, r.url, { cookie: admin }); if (c.status === 200 && !r.url.startsWith("/api/admin")) flag("ADMIN-ON-CUSTOMER(info)", m, r.url, c); }
  }
  if (mut && !/webhook|internal|csp-report/.test(r.url)) {
    for (const [label, cookie, origin] of [["CSRF-noOrigin", r.url.startsWith("/api/admin") ? admin : customer, null], ["CSRF-evilOrigin", r.url.startsWith("/api/admin") ? admin : customer, "https://evil.example"]]) {
      if (/\/auth\/(login|register|forgot|reset|verify|resend)/.test(r.url) && label) {/* still must be refused */}
      const x = await call(m, r.url, { cookie, origin }); if (x.status < 400 || x.status >= 500) flag(label, m, r.url, x);
    }
  }
}
console.log(`${n} route/method pairs probed`); console.log(findings.length ? findings.join("\n") : "no findings");
process.exit(findings.length === 0 ? 0 : 1);

// Production-mode security probes (npm run security:probes) against `next start` (NODE_ENV=production) on a THROW-AWAY database holding the fixtures. Start the
// server with NEXT_PUBLIC_SITE_URL=https://lh-staging.example.test and JOBS_SECRET=<any value>, then run with BASE (default http://localhost:3300), ORIGIN (that site
// URL) and the same JOBS_SECRET. It checks: development-only routes are closed; the jobs endpoint refuses callers without the secret; the administrator cookie
// flags and the two-step-verification gate; CSRF and request-shape refusals; no account enumeration; weak passwords; reflected XSS and SQL-injection strings;
// unsigned webhooks; customer-data boundaries; response headers; and rate limiting. It SENDS FAILED SIGN-INS, so never run it against a real site. Every probe
// asserts an observed value; nothing is reported as passed unless it ran.
if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(process.env.BASE ?? "http://localhost:3300")) throw new Error("BASE must be a local server on a throw-away database");
const BASE = process.env.BASE ?? "http://localhost:3300";
const ORIGIN = process.env.ORIGIN ?? "https://lh-staging.example.test";
const JOBS = process.env.JOBS_SECRET;
const run = Date.now();
let failed = 0;
let count = 0;
const check = (ok, msg, detail = "") => { count++; console.log(`${ok ? "PASS" : "FAIL"}  ${msg}${!ok && detail ? `\n        ${detail}` : ""}`); if (!ok) failed++; };
const call = async (method, path, o = {}) => {
  const headers = { ...(o.body !== undefined ? { "content-type": o.type ?? "application/json" } : {}), ...(o.origin === null ? {} : { origin: o.origin ?? ORIGIN }), ...(o.headers ?? {}) };
  const r = await fetch(BASE + path, { method, headers, body: o.body === undefined ? undefined : typeof o.body === "string" ? o.body : JSON.stringify(o.body), redirect: "manual" });
  return { status: r.status, text: await r.text(), headers: r.headers };
};
const json = (r) => { try { return JSON.parse(r.text); } catch { return null; } };

// development-only routes
check((await call("GET", "/api/dev/outbox")).status === 404, "/api/dev/outbox is closed in production (404)");
check((await call("POST", "/api/dev/fake-payment", { body: { providerPaymentId: "fake_pay_000000000000000000000000", outcome: "paid" } })).status === 404, "/api/dev/fake-payment is closed in production (404)");

// scheduled-job endpoint
check((await call("POST", "/api/internal/jobs/sendEmails", { origin: null })).status === 401, "jobs endpoint: no credential is refused (401)");
check((await call("POST", "/api/internal/jobs/sendEmails", { origin: null, headers: { authorization: "Bearer wrong-secret" } })).status === 401, "jobs endpoint: a wrong secret is refused (401)");
if (JOBS) {
  check((await call("POST", "/api/internal/jobs/noSuchJob", { origin: null, headers: { authorization: `Bearer ${JOBS}` } })).status === 404, "jobs endpoint: the right secret with an unknown job name answers 404");
  // GET exists on purpose for Vercel Cron (it can only send GET + a Bearer secret); it is the same handler, so it is exactly as closed as POST.
  check((await call("GET", "/api/internal/jobs/sendEmails", { origin: null })).status === 401, "jobs endpoint: GET with no credential is refused (401)");
  check((await call("GET", "/api/internal/jobs/sendEmails", { origin: null, headers: { authorization: "Bearer wrong-secret" } })).status === 401, "jobs endpoint: GET with a wrong secret is refused (401)");
}

// administrator sign-in cookie and the production MFA gate
const login = await call("POST", "/api/admin/auth/login", { body: { email: "fixture-admin@example.test", password: "fixture-admin-dev-password" } });
const setCookie = login.headers.get("set-cookie") ?? "";
check(login.status === 200 && /^__Host-lh_admin=/.test(setCookie), "admin sign-in sets the __Host- session cookie", `${login.status} ${setCookie.slice(0, 40)}`);
check(/HttpOnly/i.test(setCookie) && /SameSite=Strict/i.test(setCookie) && /;\s*Secure/i.test(setCookie) && /Path=\//.test(setCookie), "the cookie is HttpOnly, Secure, SameSite=Strict, Path=/", setCookie.replace(/=[^;]+/, "=…"));
const cookie = setCookie.split(";")[0];
for (const path of ["/api/admin/dashboard", "/api/admin/orders", "/api/admin/licences"]) {
  const r = await call("GET", path, { headers: { cookie } });
  check(r.status === 403 && json(r)?.error?.code === "mfa_required", `${path}: a password-only administrator session is refused until two-step verification is set up (403 mfa_required)`, `${r.status} ${r.text.slice(0, 80)}`);
}
check((await call("GET", "/api/admin/dashboard")).status === 401, "admin API without a session: 401");

// CSRF and request shape
check((await call("POST", "/api/auth/login", { origin: "https://evil.example", body: { email: "a@example.test", password: "x" } })).status === 403, "a state-changing request from a foreign Origin is refused (403)");
check((await call("POST", "/api/auth/login", { origin: null, body: { email: "a@example.test", password: "x" } })).status === 403, "a state-changing request with no Origin is refused (403)");
check((await call("POST", "/api/auth/login", { body: "{bad" })).status === 400, "malformed JSON answers 400");
check((await call("POST", "/api/auth/login", { body: "x", type: "text/plain" })).status === 400, "a non-JSON content type answers 400");

// account enumeration
const unknown = await call("POST", "/api/auth/login", { body: { email: `nobody-${run}@example.test`, password: "Wrong-password-123" } });
const known = await call("POST", "/api/auth/login", { body: { email: "fixture-customer@example.test", password: "Wrong-password-123" } });
check(unknown.status === known.status && unknown.text === known.text, "login: an unknown and a known email get the same answer", `${unknown.status} ${unknown.text} | ${known.status} ${known.text}`);
const f1 = await call("POST", "/api/auth/forgot-password", { body: { email: `nobody-${run}@example.test` } });
const f2 = await call("POST", "/api/auth/forgot-password", { body: { email: "fixture-customer@example.test" } });
check(f1.status === f2.status && f1.text === f2.text, "forgot-password: an unknown and a known email get the same answer", `${f1.status} | ${f2.status}`);

// input validation, XSS, SQL injection
check((await call("POST", "/api/auth/register", { body: { email: `weak-${run}@example.test`, password: "password123", name: "X" } })).status === 400, "a short or common password is refused (400)");
const xss = await call("GET", `/products?q=${encodeURIComponent("<script>alert(1)</script>")}`);
check(!xss.text.includes("<script>alert(1)</script>"), "a script in a search parameter is not reflected into the page");
const sqli = await call("GET", `/products/${encodeURIComponent("x'; DROP TABLE \"ProductVariant\"; --")}`);
check(sqli.status === 404, "a SQL-injection string as a product slug answers 404 and is harmless", String(sqli.status));
check((await call("GET", "/products")).status === 200, "…and the catalogue still works afterwards");

// payment webhook and customer-data boundaries
const hook = await call("POST", "/api/payments/webhook/stripe", { origin: null, body: { id: "evt_1", type: "checkout.session.completed" } });
check([400, 401, 503].includes(hook.status), "an unsigned payment webhook is never accepted", String(hook.status));
check((await call("POST", "/api/orders/x/licences/y/reveal", { body: {} })).status === 401, "licence reveal without a session: 401");
check((await call("GET", "/api/customer/export")).status === 401, "customer data export without a session: 401");

// headers
const home = await call("GET", "/");
check(home.headers.get("x-powered-by") === null, "X-Powered-By is not sent");
check(home.headers.get("x-content-type-options") === "nosniff" && /deny/i.test(home.headers.get("x-frame-options") ?? "") && /max-age=\d{7,}/.test(home.headers.get("strict-transport-security") ?? ""), "nosniff, frame denial and HSTS are sent");
check(Boolean(home.headers.get("content-security-policy-report-only") ?? home.headers.get("content-security-policy")), "a Content-Security-Policy (report-only) is sent");

// rate limiting last, with identities no earlier run has used
const wrong = [];
for (let i = 0; i < 12; i++) wrong.push((await call("POST", "/api/auth/login", { body: { email: `victim-${run}@example.test`, password: `Wrong-password-${i}-xx` } })).status);
check(wrong[0] === 401 && wrong.includes(429) && wrong.indexOf(429) <= 11, "customer sign-in is rate limited after repeated failures", wrong.join(" "));
const wrongA = [];
for (let i = 0; i < 12; i++) wrongA.push((await call("POST", "/api/admin/auth/login", { body: { email: `adminvictim-${run}@example.test`, password: `wrong-${i}` } })).status);
check(wrongA[0] === 401 && wrongA.includes(429) && wrongA.indexOf(429) <= 11, "administrator sign-in is rate limited after repeated failures (10 per account per 15 min, rateLimit.ts adminAccount)", wrongA.join(" "));

console.log(`\n${count - failed}/${count} probes passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);

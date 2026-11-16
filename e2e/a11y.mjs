// Accessibility checks: axe-core (WCAG 2.0/2.1 A and AA rules) run in a real browser over the public storefront, the signed-in customer
// account and the administration console, at desktop and phone width. Same environment as the other browser suites (e2e/README.md): a
// throw-away database with the fixtures, the dev server on E2E_BASE. Run it after e2e:checkout and e2e:features so the account has orders.
//
// Policy: a "serious" or "critical" violation FAILS the run unless it is recorded in e2e/a11y-baseline.json (a known, already-reported
// problem that belongs to the bug-fixing phase). So the suite catches every NEW problem while the existing ones are tracked, not hidden:
// each baseline entry is printed on every run, and an entry that no longer occurs is reported so it can be deleted. "minor"/"moderate"
// findings are printed as warnings. Automated rules find roughly a third of accessibility problems: this is a floor, not a certification.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { launch } from "./cdp.mjs";

const BASE = process.env.E2E_BASE ?? "http://localhost:3217";
const FIXTURE = { customer: "fixture-customer@example.test", customerPassword: "fixture-customer-dev-password", admin: "fixture-admin@example.test", adminPassword: "fixture-admin-dev-password" };
const SLUG = "fixture-office-suite";
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const BASELINE_FILE = new URL("./a11y-baseline.json", import.meta.url);
const WRITE_BASELINE = process.env.A11Y_WRITE_BASELINE === "1";

const AXE = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const baseline = (() => { try { return new Set(JSON.parse(readFileSync(BASELINE_FILE, "utf8")).known); } catch { return new Set(); } })();

const PUBLIC = ["/", "/products", `/products/${SLUG}`, "/categories", "/publishers", "/compare", "/wishlist", "/help", "/terms", "/login", "/register", "/forgot-password", "/checkout", "/this-page-does-not-exist"];
const CUSTOMER = ["/account", "/account/orders", "/account/addresses", "/account/support"];
const ADMIN = ["/admin", "/admin/products", "/admin/orders", "/admin/customers", "/admin/licences", "/admin/support", "/admin/coupons", "/admin/reports", "/admin/exceptions", "/admin/jobs", "/admin/settings", "/admin/navigation", "/admin/configuration", "/admin/audit"];
const PHONE = new Set(["/", "/products", `/products/${SLUG}`, "/login", "/checkout", "/account/orders", "/admin"]);

const results = [];
const seen = new Set();
let warnings = 0;
const check = (ok, msg, detail = "") => {
  results.push({ ok, msg });
  console.log(`${ok ? "PASS" : "FAIL"}  ${msg}${!ok && detail ? `\n        ${detail}` : ""}`);
  if (!ok) process.exitCode = 1;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function scan(browser, path, label) {
  await browser.goto(`${BASE}${path}`);
  await sleep(1200); // client components hydrate and fetch after load
  const found = await browser.js(`(async () => {
    if (!window.axe) { ${JSON.stringify("")}; (0, eval)(${JSON.stringify(AXE)}); }
    const r = await window.axe.run(document, { runOnly: { type: "tag", values: ${JSON.stringify(TAGS)} }, resultTypes: ["violations"] });
    return r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, count: v.nodes.length, sample: v.nodes[0].target.join(" ").slice(0, 120) }));
  })()`);
  const blocking = found.filter((v) => v.impact === "serious" || v.impact === "critical");
  const fresh = [];
  for (const v of blocking) {
    const key = `${path}|${v.id}`;
    seen.add(key);
    if (!baseline.has(key)) fresh.push(v);
  }
  for (const v of found.filter((x) => x.impact !== "serious" && x.impact !== "critical")) { warnings++; console.log(`WARN  ${label} ${path}: ${v.id} (${v.impact}) x${v.count} - ${v.help}`); }
  for (const v of blocking.filter((x) => baseline.has(`${path}|${x.id}`))) console.log(`KNOWN ${label} ${path}: ${v.id} (${v.impact}) x${v.count} - ${v.help}`);
  check(WRITE_BASELINE || fresh.length === 0, `${label} ${path} has no new serious or critical accessibility violations`, fresh.map((v) => `${v.id} (${v.impact}) x${v.count}: ${v.help}; e.g. ${v.sample}`).join("\n        "));
}

async function main() {
  if (!["localhost", "127.0.0.1"].includes(new URL(BASE).hostname)) throw new Error("E2E_BASE must be local");
  const b = await launch(9337);
  const a = await launch(9338);
  try {
    for (const p of PUBLIC) await scan(b, p, "desktop public");
    await b.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    for (const p of PUBLIC.filter((x) => PHONE.has(x))) await scan(b, p, "phone public");
    await b.send("Emulation.clearDeviceMetricsOverride");

    await b.goto(`${BASE}/login?next=/account`);
    await b.waitFor(`document.querySelector('input[type=email]')`, 60000, "sign-in form");
    await b.fill("input[type=email]", FIXTURE.customer);
    await b.fill("input[type=password]", FIXTURE.customerPassword);
    await b.click("main form button[type=submit]");
    await b.waitFor(`location.pathname.startsWith('/account')`, 60000, "customer signed in");
    for (const p of CUSTOMER) await scan(b, p, "desktop customer");
    await b.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    for (const p of CUSTOMER.filter((x) => PHONE.has(x))) await scan(b, p, "phone customer");

    await a.goto(`${BASE}/admin/login`);
    await a.waitFor(`document.querySelector('#admin-email')`, 60000, "admin sign-in form");
    await a.fill("#admin-email", FIXTURE.admin);
    await a.fill("#admin-password", FIXTURE.adminPassword);
    await a.click("form button[type=submit]");
    await a.waitFor(`location.pathname.startsWith('/admin') && location.pathname !== '/admin/login'`, 60000, "admin signed in");
    for (const p of ADMIN) await scan(a, p, "desktop admin");
    await a.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    for (const p of ADMIN.filter((x) => PHONE.has(x))) await scan(a, p, "phone admin");
  } catch (e) {
    check(false, `run aborted: ${e.message}`);
  } finally {
    await a.close();
    await b.close();
  }
  const stale = [...baseline].filter((k) => !seen.has(k));
  if (stale.length) console.log(`\nNOTE  ${stale.length} baseline entr${stale.length === 1 ? "y" : "ies"} no longer occur (fixed? remove from e2e/a11y-baseline.json):\n      ${stale.join("\n      ")}`);
  if (WRITE_BASELINE) {
    writeFileSync(BASELINE_FILE, `${JSON.stringify({ note: "Known serious/critical axe violations, recorded for the bug-fixing phase. Format: <path>|<rule id>. Remove an entry when it is fixed; never add one to make CI pass without reporting it.", known: [...seen].sort() }, null, 2)}\n`);
    console.log(`\nWrote ${seen.size} baseline entries to e2e/a11y-baseline.json`);
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} pages clean (${warnings} warnings, ${seen.size} known serious/critical findings)`);
  const MIN = Number(process.env.E2E_MIN_CHECKS ?? 0);
  if (results.length < MIN) { console.log(`FAIL  only ${results.length} pages were scanned; at least ${MIN} are expected`); process.exitCode = 1; }
}

main().catch((e) => { console.error(e); process.exit(1); });

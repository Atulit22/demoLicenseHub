// Administration console, driven in a real browser and checked against the database. Run AFTER e2e:warmup on a fresh throw-away database and the
// dev server (e2e/README.md). Same rules as the other suites: every check compares an observed value with an expected one and can fail.
//
//   A1  sign-out ends the session on the SERVER (replaying the old cookie is refused), and signing in again works
//   A2  role separation in the UI: an ordinary administrator is refused the audit log and administrator management, cannot approve image rights
//   A3  product: create a draft, edit it, see it in the list
//   A4  product image: upload (unverified, hidden from the public), refused approval for the ordinary administrator, approved by a super
//       administrator with a rights record, then public; withdrawn rights hide it again
//   A5  licence-key import through the UI: preview stores nothing, commit adds exactly the new keys, keys are stored encrypted, a repeat is rejected
//   A6  navigation editor: invalid JSON is refused, a valid edit is saved and served, "Restore built-in menus" returns to the built-in set
//   A7  read-only monitoring pages render real data: orders, customers, outbox, exceptions, jobs, reports and the sales CSV
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { launch } from "./cdp.mjs";

const BASE = process.env.E2E_BASE ?? "http://localhost:3217";
const DB = process.env.E2E_DB_URL;
const SUPER = { email: "fixture-admin@example.test", password: "fixture-admin-dev-password" };
const STAFF = { email: "e2e-staff@example.test", password: "e2e-staff-password-Q7vK2mXp9" };
const SLUG = "fixture-office-suite";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

const results = [];
const check = (cond, msg, detail = "") => {
  results.push({ ok: !!cond, msg });
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}${!cond && detail ? `\n        ${detail}` : ""}`);
  if (!cond) process.exitCode = 1;
  return !!cond;
};
const canon = (v) => JSON.stringify(v);
const eq = (actual, expected, msg) => check(canon(actual) === canon(expected), msg, `expected ${canon(expected)}\n        actual   ${canon(actual)}`);
const must = (cond, msg, detail) => { if (!check(cond, msg, detail)) throw new Error(`cannot continue: ${msg}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sql = async (text, values) => { const c = new pg.Client({ connectionString: DB }); await c.connect(); try { return (await c.query(text, values)).rows; } finally { await c.end(); } };
const one = async (text, values) => (await sql(text, values))[0];
const setValue = (selector, value) => `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('no ${selector.replace(/'/g, "")}'); const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); return true; })()`;
const clickExact = (b, text, scope = "document") => b.js(`(() => { const el = [...${scope}.querySelectorAll('button,a')].find((e) => e.textContent.trim() === ${JSON.stringify(text)}); if (!el) throw new Error('no button "${text}"'); el.click(); return true; })()`);

async function signIn(b, who) {
  await b.goto(`${BASE}/admin/login`);
  await b.waitFor(`document.querySelector('#admin-email')`, 60000, "admin sign-in form");
  await b.fill("#admin-email", who.email);
  await b.fill("#admin-password", who.password);
  await b.click("form button[type=submit]");
  await b.waitFor(`location.pathname.startsWith('/admin') && location.pathname !== '/admin/login'`, 60000, "admin signed in");
}
async function chooseFile(b, selector, path) {
  const { root } = await b.send("DOM.getDocument", {});
  const { nodeId } = await b.send("DOM.querySelector", { nodeId: root.nodeId, selector });
  if (!nodeId) throw new Error(`no ${selector}`);
  await b.send("DOM.setFileInputFiles", { nodeId, files: [path] });
}
const api = (b, method, path, body) => b.js(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { 'content-type': 'application/json' }, ${body === undefined ? "" : `body: JSON.stringify(${JSON.stringify(body)})`} }).then(async r => ({ status: r.status, text: await r.text() }))`);

async function main() {
  if (!DB) throw new Error("E2E_DB_URL is not set");
  if (!["localhost", "127.0.0.1"].includes(new URL(BASE).hostname)) throw new Error("E2E_BASE must be local");
  const { db } = await one(`SELECT current_database() AS db`);
  if (!/(throwaway|e2e|test)/i.test(db)) throw new Error(`refusing to run against "${db}": not a throw-away database`);
  const work = mkdtempSync(join(tmpdir(), "lh-admin-e2e-"));

  // an ordinary administrator, created the only supported way (the operator script), in the throw-away database
  if (!(await one(`SELECT 1 AS x FROM "AdminUser" WHERE email = $1`, [STAFF.email]))) {
    execFileSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--import", "./scripts/register-alias.mjs", "scripts/create-admin.ts", "--email", STAFF.email, "--name", "E2E Staff", "--role", "admin", "--password-stdin", "--yes"], { input: `${STAFF.password}\n`, env: { ...process.env, DATABASE_URL: DB }, stdio: ["pipe", "ignore", "pipe"] });
  }
  eq((await one(`SELECT role FROM "AdminUser" WHERE email = $1`, [STAFF.email]))?.role, "admin", "A0 the ordinary administrator exists with the role admin");

  const a = await launch(9351); // super administrator
  const s = await launch(9352); // ordinary administrator
  try {
    // ---------------- A1 sign-out ends the session on the server ----------------
    await signIn(a, SUPER);
    const cookies = (await a.send("Network.getCookies", { urls: [BASE] })).cookies.filter((c) => /lh_admin/.test(c.name));
    must(cookies.length === 1, "A1 the administrator session cookie is set");
    check(cookies[0].httpOnly && cookies[0].sameSite === "Strict", "A1 the session cookie is HttpOnly and SameSite=Strict", canon({ httpOnly: cookies[0].httpOnly, sameSite: cookies[0].sameSite }));
    const replay = `${cookies[0].name}=${cookies[0].value}`;
    await a.goto(`${BASE}/admin`);
    await a.waitFor(`[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Sign out')`, 30000, "Sign out button");
    await clickExact(a, "Sign out");
    await a.waitFor(`location.pathname === '/admin/login'`, 30000, "back at sign-in");
    check(true, "A1 Sign out returns to the sign-in page");
    const old = await fetch(`${BASE}/api/admin/dashboard`, { headers: { cookie: replay } });
    eq(old.status, 401, "A1 the old session cookie is refused after sign-out (the session is revoked on the server)");
    await a.goto(`${BASE}/admin`);
    await a.waitFor(`location.pathname === '/admin/login'`, 30000, "redirected to sign-in");
    check(true, "A1 without a session /admin redirects to sign-in");
    await signIn(a, SUPER);
    check((await a.url()).startsWith("/admin"), "A1 signing in again works");

    // ---------------- A2 role separation in the UI ----------------
    await signIn(s, STAFF);
    for (const path of ["/admin/audit", "/admin/admin-users"]) {
      await s.goto(`${BASE}${path}`);
      await sleep(800);
      const txt = await s.text();
      check(/do not have access/i.test(txt), `A2 an ordinary administrator is refused ${path}`, txt.slice(0, 160));
    }
    eq((await api(s, "GET", "/api/admin/audit")).status, 403, "A2 the audit-log API answers 403 to an ordinary administrator");
    eq((await api(s, "GET", "/api/admin/admin-users")).status, 403, "A2 the administrator-management API answers 403");
    eq((await api(s, "POST", "/api/admin/payments/x/refunds", { amountCents: 100, reason: "x", confirm: true })).status, 403, "A2 an ordinary administrator cannot refund (refunds:process)");
    await s.goto(`${BASE}/admin/products`);
    check(!/(not allowed|forbidden)/i.test(await s.text()) && /Products/.test(await s.text()), "A2 …but can open the product list");

    // ---------------- A3 product: create a draft, edit it ----------------
    const NAME = "E2E Admin Test Product";
    await a.goto(`${BASE}/admin/products/new`);
    await a.waitFor(`document.querySelector('input[name=name]')`, 30000, "new product form");
    await a.js(setValue("input[name=name]", NAME));
    const pub = await a.js(`[...document.querySelector('select[name=publisherId]').options].find(o => o.value)?.value`);
    await a.js(setValue("select[name=publisherId]", pub));
    await a.js(setValue("input[name=shortDescription]", "Created by the admin browser suite"));
    await a.clickText("Create draft", "button");
    await a.waitFor(`/^\\/admin\\/products\\/[^/]+$/.test(location.pathname) && location.pathname !== '/admin/products/new'`, 90000, "product page after create");
    const productId = (await a.url()).split("/").pop();
    const created = await one(`SELECT v.name, v.slug, v.status, v.origin, v.id AS vid FROM "ProductVariant" v WHERE v.id = $1 OR v."familyId" = $1`, [productId]).catch(() => null);
    must(created && created.name === NAME, "A3 the product was created and stored under the name entered", canon(created));
    eq({ status: created.status, origin: created.origin }, { status: "draft", origin: "commercial" }, "A3 it is a DRAFT commercial product (the server fixes status and origin; it is not on sale)");
    // the proxy answers a real 404 for a page that does not exist (a draft is not a page), the live product still answers 200
    const draftRes = await fetch(`${BASE}/products/${created.slug}`);
    const draftHtml = await draftRes.text();
    check(draftRes.status === 404 && !draftHtml.includes(NAME) && !draftHtml.includes("Created by the admin browser suite"), "A3 a draft product answers HTTP 404 and none of its content is in the page", `status ${draftRes.status}`);
    eq([(await fetch(`${BASE}/products/${SLUG}`)).status, (await fetch(`${BASE}/products/no-such-product-${Date.now()}`)).status, (await fetch(`${BASE}/products/%E0%A4%A`)).status], [200, 404, 404], "A3 a live product answers 200; an unknown slug and a malformed one answer 404");
    const vid = created.vid;

    // ---------------- A4 image upload and rights approval ----------------
    writeFileSync(join(work, "pixel.png"), PNG);
    writeFileSync(join(work, "evil.png"), Buffer.from("<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>"));
    await s.goto(`${BASE}/admin/products/${productId}`);
    await s.waitFor(`document.querySelector('#image-file')`, 30000, "image upload form (ordinary administrator)");
    await chooseFile(s, "#image-file", join(work, "evil.png"));
    await s.waitFor(`[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Upload image')`, 10000);
    await s.clickText("Upload image", "button");
    await s.waitFor(`document.querySelector('[role=alert]') && [...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Upload image')`, 60000, "the refused upload is reported");
    eq((await one(`SELECT count(*)::int AS n FROM "MediaFile"`)).n, 0, "A4 a script disguised as .png (an SVG) is refused: nothing is stored");
    await chooseFile(s, "#image-file", join(work, "pixel.png"));
    await s.js(setValue("input[name=alt]", "A one-pixel test image"));
    await s.clickText("Upload image", "button");
    await s.waitFor(`document.body.innerText.includes('Rights: unverified')`, 30000, "uploaded image shown as unverified");
    const media = await one(`SELECT id, "contentType", "byteSize" FROM "MediaFile"`);
    eq({ type: media.contentType, size: media.byteSize }, { type: "image/png", size: PNG.length }, "A4 the upload is stored as the type detected from its bytes");
    check((await fetch(`${BASE}/media/${media.id}`)).status === 404, "A4 an UNVERIFIED image is not public (404 for visitors)");
    check((await api(s, "GET", `/media/${media.id}`)).status === 200, "A4 …but an administrator can preview it");
    // the ordinary administrator cannot record the rights (catalogue:approve is super-administrator only)
    const refuse = await api(s, "PATCH", `/api/admin/products/${productId}/images`, { index: 0, rightsAuthorized: true, rightsRef: "Email from the publisher, 2026-11-01" });
    eq(refuse.status, 403, "A4 an ordinary administrator cannot approve image rights (403)");
    eq((await one(`SELECT images->0->>'rights' AS r FROM "ProductVariant" WHERE id = $1`, [vid])).r, "unverified", "A4 …and the image is still unverified in the database");
    // the super administrator approves it through the page, with a rights record
    await a.goto(`${BASE}/admin/products/${productId}`);
    await a.waitFor(`[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Edit rights')`, 30000, "Edit rights");
    await clickExact(a, "Edit rights");
    await a.waitFor(`document.querySelector('input[name=rightsAuthorized]')`, 10000);
    await a.js(`document.querySelector('input[name=rightsAuthorized]').click()`);
    await a.js(setValue("input[name=rightsRef]", "Written licence from the publisher, ref E2E-1"));
    await a.clickText("Save rights", "button");
    await a.waitFor(`document.body.innerText.includes('Rights: authorized')`, 30000, "the image now shows Rights: authorized");
    const img = await one(`SELECT images->0->>'rights' AS rights, images->0->>'rightsRef' AS ref FROM "ProductVariant" WHERE id = $1`, [vid]);
    eq(img, { rights: "authorized", ref: "Written licence from the publisher, ref E2E-1" }, "A4 the super administrator's approval is stored with its rights record");
    const approvedAudit = await one(`SELECT count(*)::int AS n FROM "AdminAuditLog" WHERE action ILIKE '%image%'`);
    check(approvedAudit.n >= 2, "A4 the upload and the approval are in the audit log", canon(approvedAudit));
    const pubImg = await fetch(`${BASE}/media/${media.id}`);
    check(pubImg.status === 200 && pubImg.headers.get("x-content-type-options") === "nosniff" && /sandbox/.test(pubImg.headers.get("content-security-policy") ?? ""), "A4 an AUTHORIZED image is served with nosniff and a sandbox CSP", `${pubImg.status}`);

    // ---------------- A5 licence-key import in the UI ----------------
    const stockOf = async () => (await one(`SELECT count(*)::int AS n FROM "LicenceInventory" WHERE status = 'available' AND "variantId" = (SELECT id FROM "ProductVariant" WHERE "catalogueProductId" = $1)`, [SLUG])).n;
    const before = await stockOf();
    const keys = ["E2EADM-AAAAA-00001", "E2EADM-AAAAA-00002", "E2EADM-AAAAA-00003"];
    writeFileSync(join(work, "keys.txt"), keys.join("\n"));
    await a.goto(`${BASE}/admin/licences/import`);
    await a.waitFor(`document.querySelector('#import-file')`, 30000, "import form");
    await chooseFile(a, "#import-file", join(work, "keys.txt"));
    await a.waitFor(`document.querySelector('select')`, 10000);
    await a.js(setValue("select", SLUG));
    await a.clickText("Check file", "button");
    await a.waitFor(`document.querySelector('[aria-label="Import preview"]')`, 30000, "import preview");
    eq(await stockOf(), before, "A5 the preview stored nothing");
    const previewText = await a.js(`document.querySelector('[aria-label="Import preview"]').innerText`);
    check(!keys.some((k) => previewText.includes(k)), "A5 the preview does not echo the keys back in full", previewText.slice(0, 200));
    await a.clickText("Import", "button");
    await a.waitFor(`document.body.innerText.includes('Import complete')`, 30000, "import complete");
    eq(await stockOf(), before + 3, "A5 the import added exactly the three new keys to available stock");
    const stored = await sql(`SELECT "keyCiphertext" AS c FROM "LicenceInventory" WHERE "keyCiphertext" IS NOT NULL ORDER BY "createdAt" DESC LIMIT 3`).catch(() => []);
    check(stored.length === 3 && stored.every((r) => !keys.some((k) => String(r.c).includes(k))), "A5 the imported keys are stored as ciphertext, not plaintext", canon(stored).slice(0, 120));
    check((await one(`SELECT count(*)::int AS n FROM "AdminAuditLog" WHERE action ILIKE '%licence%'`)).n >= 1, "A5 the import is audited");
    await chooseFile(a, "#import-file", join(work, "keys.txt")).catch(() => {});
    await a.goto(`${BASE}/admin/licences/import`);
    await a.waitFor(`document.querySelector('#import-file')`, 30000);
    await chooseFile(a, "#import-file", join(work, "keys.txt"));
    await a.js(setValue("select", SLUG));
    await a.clickText("Check file", "button");
    await a.waitFor(`document.querySelector('[aria-label="Import preview"]')`, 30000, "second preview");
    const second = await a.js(`document.querySelector('[aria-label="Import preview"]').innerText`);
    check(/duplicate|already/i.test(second), "A5 importing the same keys again is flagged as duplicates", second.slice(0, 240));
    eq(await stockOf(), before + 3, "A5 …and stock is unchanged");

    // ---------------- A5b supplier-confirmed expiry on a key (rule D-10) ----------------
    const stockedKey = await one(`SELECT id FROM "LicenceInventory" WHERE "keyCiphertext" IS NOT NULL ORDER BY "createdAt" DESC, id LIMIT 1`);
    await a.goto(`${BASE}/admin/licences/${stockedKey.id}`);
    await a.waitFor(`[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Record expiry')`, 60000, "Record expiry button");
    await clickExact(a, "Record expiry");
    await a.waitFor(`document.querySelector('dialog[open]')`, 10000, "expiry dialog");
    const dlg = `document.querySelector('dialog[open]')`;
    await a.js(`(() => { const i = [...${dlg}.querySelectorAll('input')]; const set = (el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); }; set(i[0], '2031-06-30'); set(i[1], 'SUP-MAIL-E2E'); set(i[2], 'Supplier confirmed by email'); return i.length; })()`);
    await clickExact(a, "Save expiry", dlg);
    await a.waitFor(`document.querySelector('[role=alert]')`, 15000, "a bare date is refused with a message");
    check(/full UTC timestamp/.test(await a.js(`document.querySelector('[role=alert]').innerText`)), "A5b a bare date is refused with a plain explanation");
    eq((await one(`SELECT "expiresAt" FROM "LicenceInventory" WHERE id = $1`, [stockedKey.id])).expiresAt, null, "A5b …and nothing was stored");
    await a.goto(`${BASE}/admin/licences/${stockedKey.id}`);
    await a.waitFor(`[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Record expiry')`, 60000, "Record expiry button (again)");
    await clickExact(a, "Record expiry");
    await a.waitFor(`document.querySelector('dialog[open]')`, 10000, "expiry dialog (again)");
    await a.js(`(() => { const i = [...${dlg}.querySelectorAll('input')]; const set = (el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); }; set(i[0], '2031-06-30T12:00:00Z'); set(i[1], 'SUP-MAIL-E2E'); set(i[2], 'Supplier confirmed by email'); })()`);
    await clickExact(a, "Save expiry", dlg);
    await a.waitFor(`document.body.innerText.includes('Supplier-confirmed expiry') && document.body.innerText.includes('SUP-MAIL-E2E')`, 30000, "the page shows the recorded expiry and its reference");
    // (the column is "timestamp without time zone" holding UTC; the raw pg client would read it as local time, so it is converted to an instant in SQL)
    eq(await one(`SELECT ("expiresAt" AT TIME ZONE 'UTC') AS at, "expiryRef" AS ref FROM "LicenceInventory" WHERE id = $1`, [stockedKey.id]).then((r) => ({ at: r.at.toISOString(), ref: r.ref })), { at: "2031-06-30T12:00:00.000Z", ref: "SUP-MAIL-E2E" }, "A5b a full UTC timestamp and the supplier's reference are saved");
    check((await one(`SELECT count(*)::int AS n FROM "AdminAuditLog" WHERE action = 'licence.expiry.set'`)).n === 1, "A5b the change is in the audit log");

    // ---------------- A6 navigation editor ----------------
    await a.goto(`${BASE}/admin/navigation`);
    await a.waitFor(`document.querySelector('#menus-json')`, 30000, "navigation editor");
    const original = await a.js(`document.querySelector('#menus-json').value`);
    await a.js(setValue("#menus-json", "{ not json"));
    await a.clickText("Save menus", "button");
    await a.waitFor(`document.body.innerText.includes('not valid JSON')`, 10000, "syntax error shown");
    check(true, "A6 invalid JSON is refused in the browser before anything is sent");
    const menus = JSON.parse(original);
    menus[0].label = "E2E Renamed Menu";
    await a.js(setValue("#menus-json", JSON.stringify(menus, null, 2)));
    await a.clickText("Save menus", "button");
    await a.waitFor(`document.body.innerText.includes('Menus saved')`, 30000, "menus saved");
    const saved = await api(a, "GET", "/api/admin/navigation");
    check(saved.text.includes("E2E Renamed Menu") && /"source":"custom"/.test(saved.text), "A6 the edited menus are saved as custom", saved.text.slice(0, 160));
    const evil = JSON.parse(original); evil[0].viewAll = "https://evil.example/phish";
    const bad = await api(a, "PATCH", "/api/admin/navigation", { menus: evil });
    eq(bad.status, 400, "A6 a menu link to another site is refused by the server (400)");
    await a.goto(`${BASE}/admin/navigation`);
    await a.waitFor(`[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Restore built-in menus')`, 30000, "restore button");
    await clickExact(a, "Restore built-in menus");
    await a.waitFor(`document.querySelector('dialog[open]')`, 10000, "confirmation dialog");
    await clickExact(a, "Restore", `document.querySelector('dialog[open]')`);
    await a.waitFor(`fetch('/api/admin/navigation').then(r => r.text()).then(t => { window.__nav = t; }) && window.__nav && window.__nav.includes('"source":"built-in"')`, 30000, "the server reports the built-in menus");
    const restored = await api(a, "GET", "/api/admin/navigation");
    check(!restored.text.includes("E2E Renamed Menu") && /"source":"built-in"/.test(restored.text), "A6 restoring returns to the built-in menus", restored.text.slice(0, 160));

    // ---------------- A7 monitoring pages and exports ----------------
    for (const [path, expect] of [["/admin/orders", /LH-\d{8}-|No orders/i], ["/admin/customers", /fixture-customer@example\.test/], ["/admin/jobs", /Jobs|job/i], ["/admin/exceptions", /xception/], ["/admin/reports", /Gross sales|No (paid )?orders|sales/i], ["/admin/configuration", /Database|Environment/]]) {
      await a.goto(`${BASE}${path}`);
      await sleep(600);
      const t = await a.text();
      check(expect.test(t) && !/Something went wrong|Application error/i.test(t), `A7 ${path} renders its data`, t.slice(0, 140));
    }
    const csv = await api(a, "GET", "/api/admin/reports/sales/csv");
    check(csv.status === 200 && /^[^\n]*,/.test(csv.text), "A7 the sales CSV export downloads", `${csv.status} ${csv.text.slice(0, 80)}`);
    const dangerous = csv.text.split("\n").slice(1).some((l) => /(^|,)"?[=+@-]/.test(l.split(",")[0] ?? ""));
    check(!dangerous, "A7 the CSV has no cells starting with = + @ - (spreadsheet formula injection)");
    const outbox = await one(`SELECT count(*)::int AS n FROM "EmailOutbox"`).catch(() => ({ n: -1 }));
    check(outbox.n >= 0, "A7 the email outbox table is readable", canon(outbox));

    // ---------------- A8 publishers and categories can be created in the UI (regression: both "New" pages used to crash) ----------------
    for (const kind of ["publisher", "category"]) {
      const plural = `${kind === "publisher" ? "publishers" : "categories"}`;
      const slug = `e2e-${kind}-${Date.now()}`;
      await a.goto(`${BASE}/admin/${plural}/new`);
      await a.waitFor(`document.querySelector('main input[name=slug]') || /could not be loaded|Something went wrong/i.test(document.body.innerText)`, 60000, `${kind} form`);
      check(!!(await a.js(`!!document.querySelector('main input[name=slug]')`)) && !/could not be loaded/i.test(await a.text()), `A8 /admin/${plural}/new renders its form instead of "This screen could not be loaded"`, (await a.text()).slice(0, 160));
      await a.fill("main input[name=slug]", slug);
      await a.fill("main input[name=name]", `E2E ${kind} ${slug.slice(-6)}`);
      await a.click("main form button[type=submit]");
      await a.waitFor(`location.pathname.startsWith('/admin/${plural}/') && location.pathname !== '/admin/${plural}/new'`, 30000, `${kind} created and opened`);
      const row = await one(`SELECT id, name FROM "${kind === "publisher" ? "Publisher" : "Category"}" WHERE slug = $1`, [slug]);
      check(!!row && (await a.url()) === `/admin/${plural}/${row.id}`, `A8 creating a ${kind} stores it and opens its page`, `${canon(row)} ${await a.url()}`);
      eq((await one(`SELECT count(*)::int AS n FROM "AdminAuditLog" WHERE action = $1 AND "entityId" = $2`, [`${kind}.create`, row?.id]))?.n, 1, `A8 the ${kind} creation is audited`);
      // the same slug again is refused with a message, not a crash
      await a.goto(`${BASE}/admin/${plural}/new`);
      await a.waitFor(`document.querySelector('main input[name=slug]')`, 60000, `${kind} form (second)`);
      await a.fill("main input[name=slug]", slug);
      await a.fill("main input[name=name]", "Duplicate");
      await a.click("main form button[type=submit]");
      await sleep(1500);
      check((await a.url()).endsWith("/new") && !/could not be loaded/i.test(await a.text()), `A8 a duplicate ${kind} slug is refused on the form`, await a.url());
    }

    // ---------------- A9 the admin layout fits a phone: no sideways page scroll, no React key warning, top bar not clipped ----------------
    const batch = await one(`SELECT id FROM "LicenceBatch" ORDER BY "createdAt" DESC LIMIT 1`);
    must(!!batch, "A9 a licence batch exists to open (A5 imported one)");
    // Layout can only be judged with the stylesheet. `next dev --webpack` (what this suite is documented to use) does not compile Tailwind
    // (audit S1), so there every page is unstyled and a width check would say nothing about the app. Detect that and SKIP: a skip is never a pass.
    await a.goto(`${BASE}/admin/products`);
    const styled = await a.js(`(() => { const r = document.querySelector('[role=region]'); return !!r && getComputedStyle(r).overflowX === 'auto'; })()`);
    if (!styled) console.log("SKIP  A9 layout checks: the stylesheet is not compiled in this server (webpack dev); run the suite against `next dev` (Turbopack) or `next start` to check layout");
    for (const width of styled ? [390, 1280] : []) {
      await a.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
      for (const path of ["/admin", "/admin/products", "/admin/inventory", "/admin/licences", "/admin/licences/batches", `/admin/licences/batches/${batch.id}`]) {
        a.logs.length = 0;
        await a.goto(`${BASE}${path}`);
        await sleep(1500);
        const m = await a.js(`({ vw: document.documentElement.clientWidth, sw: document.documentElement.scrollWidth, broken: /could not be loaded/i.test(document.body.innerText) })`);
        check(m.sw <= m.vw + 1 && !m.broken, `A9 ${path} at ${width}px has no sideways page scroll`, `viewport ${m.vw}, page ${m.sw}${m.broken ? ", error boundary shown" : ""}`);
        const keyWarnings = a.logs.filter((l) => /same key|unique "key"/i.test(l));
        check(keyWarnings.length === 0, `A9 ${path} at ${width}px logs no duplicate-key warning`, keyWarnings[0]?.slice(0, 160));
      }
    }
    if (styled) {
    await a.send("Emulation.setDeviceMetricsOverride", { width: 360, height: 800, deviceScaleFactor: 1, mobile: true });
    await a.goto(`${BASE}/admin`);
    await sleep(1200);
    const bar = await a.js(`(() => { const h = document.querySelector('header'); const vw = document.documentElement.clientWidth; const right = Math.max(...[...h.querySelectorAll('button, a, span')].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0).map((r) => r.right)); return { right: Math.round(right), vw, height: Math.round(h.getBoundingClientRect().height) }; })()`);
    check(bar.right <= bar.vw && bar.height <= 56, "A9 the top bar fits a 360px phone on one line, nothing clipped", canon(bar));
    check(await a.js(`!!document.querySelector('header a[href="/admin/account"][title], header a[href="/admin/account"] .sr-only') && !!document.querySelector('header button[title="Sign out"]')`), "A9 the icon-only account and sign-out buttons keep an accessible name");
    }
    await a.send("Emulation.clearDeviceMetricsOverride");

    // ---------------- A10 sign-in events are in the audit log (regression: only data changes used to be audited) ----------------
    const events = Object.fromEntries((await sql(`SELECT action, count(*)::int AS n FROM "AdminAuditLog" WHERE action IN ('admin.login', 'admin.login.failed', 'admin.logout') GROUP BY action`)).map((r) => [r.action, r.n]));
    check((events["admin.login"] ?? 0) >= 2, "A10 successful sign-ins are audited", canon(events));
    check((events["admin.logout"] ?? 0) >= 1, "A10 the sign-out from A1 is audited", canon(events));
    const refused = await a.js(`fetch('/api/admin/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: ${JSON.stringify(SUPER.email)}, password: 'a wrong password for the e2e check' }) }).then((r) => r.status)`);
    eq(refused, 401, "A10 a wrong password is refused");
    const failed = await one(`SELECT metadata FROM "AdminAuditLog" WHERE action = 'admin.login.failed' AND "adminEmail" = $1 ORDER BY "createdAt" DESC LIMIT 1`, [SUPER.email]);
    eq(failed?.metadata?.reason, "wrong_password", "A10 the refused sign-in is audited with its reason");
    const leaked = await one(`SELECT count(*)::int AS n FROM "AdminAuditLog" WHERE metadata::text ILIKE '%' || $1 || '%' OR metadata::text ILIKE '%wrong password for the e2e%'`, [SUPER.password]);
    eq(leaked?.n, 0, "A10 no audit record contains a password");
  } catch (e) {
    check(false, `run aborted: ${e.message}`);
    try { console.log("ADMIN URL:", await a.url()); console.log((await a.text()).slice(0, 500)); console.log(a.logs.slice(-8).join("\n")); await a.screenshot("e2e-fail-admin.png"); } catch { /* ignore */ }
  } finally {
    await a.close();
    await s.close();
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed, ${failed} failed`);
  const MIN = Number(process.env.E2E_MIN_CHECKS ?? 0);
  if (results.length < MIN) { console.log(`FAIL  only ${results.length} checks ran; at least ${MIN} are expected`); process.exitCode = 1; }
}
main().catch((e) => { console.error(e); process.exit(1); });

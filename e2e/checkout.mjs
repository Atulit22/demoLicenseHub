// Manual-only fulfilment (updated 2026-12-13): S2 checks that payment assigns nothing, then an administrator selects the held key and approves via
// POST /api/fulfilment; only after that do the customer's reveal (S8) and the administrator's views (S9) run.
// Browser journey: customer checkout, licence reveal, and the administrator's view of the same order. See e2e/README.md.
//
// Rules this file follows (the previous version broke them):
//   * Every reported check compares an OBSERVED value (page text, a field, a database row, an HTTP status) with an EXPECTED one and
//     can fail. Waiting for a page state is recorded as its own check and is never reported as a pass of something else.
//   * Anything this environment cannot verify is a SKIP, printed as such, never a PASS.
//   * The database is only touched in a throw-away database: the script refuses to run otherwise.
import { createDecipheriv } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { launch } from "./cdp.mjs";

const BASE = process.env.E2E_BASE ?? "http://localhost:3217";
const DB = process.env.E2E_DB_URL;
const ENC_KEY = Buffer.from(process.env.E2E_ENCRYPTION_KEY ?? "", "base64");
const FIXTURE = { customer: "fixture-customer@example.test", customerPassword: "fixture-customer-dev-password", admin: "fixture-admin@example.test", adminPassword: "fixture-admin-dev-password" };
const SLUG = "fixture-office-suite";

// ---------- reporting ----------
const results = [];
const check = (cond, msg, detail = "") => {
  results.push({ ok: !!cond, msg });
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}${!cond && detail ? `\n        ${detail}` : ""}`);
  if (!cond) process.exitCode = 1;
  return !!cond;
};
// Canonical JSON: object keys sorted, so two equal values compare equal whatever order the database returned groups in (arrays keep their order).
const canon = (v) => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([p], [q]) => (p < q ? -1 : p > q ? 1 : 0))) : x));
const eq = (actual, expected, msg) => check(canon(actual) === canon(expected), msg, `expected ${JSON.stringify(expected)}\n        actual   ${JSON.stringify(actual)}`);
const has = (text, needle, msg) => check(String(text).includes(needle), msg, `expected the text to contain ${JSON.stringify(needle)}; text was: ${JSON.stringify(String(text).slice(0, 400))}`);
const lacks = (text, needle, msg) => check(!String(text).includes(needle), msg, `the text must NOT contain ${JSON.stringify(needle.length > 12 ? needle.slice(0, 6) + "…" : needle)}`);
const skips = [];
const skip = (msg) => { skips.push(msg); console.log(`SKIP  ${msg}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** A check that must hold for the rest of the scenario to mean anything: on failure the run stops. */
const must = (cond, msg, detail) => { if (!check(cond, msg, detail)) throw new Error(`cannot continue: ${msg}`); };

// ---------- database (throw-away only) ----------
const sql = async (text, values) => { const c = new pg.Client({ connectionString: DB }); await c.connect(); try { return (await c.query(text, values)).rows; } finally { await c.end(); } };
const one = async (text, values) => (await sql(text, values))[0];

// ---------- independent oracle for licence keys ----------
// The application's own decryption is deliberately NOT imported: this re-implements the documented v1 format (v1.<iv>.<tag>.<data>, AES-256-GCM)
// so a bug in the application's decrypt/reveal cannot make the test agree with itself.
function decryptV1(payload) {
  const [version, iv, tag, data] = payload.split(".");
  if (version !== "v1") throw new Error("unexpected ciphertext version");
  const d = createDecipheriv("aes-256-gcm", ENC_KEY, Buffer.from(iv, "base64url"));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(data, "base64url")), d.final()]).toString("utf8");
}

// The legal strings the checkout must show are read from their single source of truth.
const legalSrc = readFileSync(new URL("../src/lib/legal.ts", import.meta.url), "utf8");
const legal = (name) => { const m = legalSrc.match(new RegExp(`${name}:\\s*"((?:[^"\\\\]|\\\\.)*)"`)); if (!m) throw new Error(`legal.ts: ${name} not found`); return JSON.parse(`"${m[1]}"`); };
const LEGAL = { termsVersion: legal("termsVersion"), withdrawalVersion: legal("withdrawalVersion"), termsLabel: legal("termsLabel"), withdrawalLabel: legal("withdrawalLabel"), withdrawalNotice: legal("withdrawalNotice") };

// ---------- safety: refuse to run against anything that is not a disposable, empty fixtures database ----------
async function preflight() {
  if (!DB) throw new Error("E2E_DB_URL is not set");
  if (ENC_KEY.length !== 32) throw new Error("E2E_ENCRYPTION_KEY (the ENCRYPTION_KEY of the server under test, base64) is required to check revealed keys independently");
  const host = new URL(BASE).hostname;
  if (!["localhost", "127.0.0.1"].includes(host)) throw new Error(`E2E_BASE must be local, got ${host}`);
  const { db } = await one(`SELECT current_database() AS db`);
  if (!/(throwaway|e2e|test)/i.test(db)) throw new Error(`refusing to run: database "${db}" is not named like a throw-away database (throwaway / e2e / test)`);
  const used = await one(`SELECT (SELECT count(*) FROM "Order")::int AS orders, (SELECT count(*) FROM "Payment")::int AS payments, (SELECT count(*) FROM "LicenceAssignment")::int AS assignments, (SELECT count(*) FROM "Customer" WHERE email <> $1)::int AS others`, [FIXTURE.customer]);
  if (used.orders || used.payments || used.assignments || used.others) throw new Error(`refusing to run: the database already holds orders/payments/assignments/other customers ${JSON.stringify(used)}. Start from a fresh "npm run db:fixtures" database.`);
  console.log(`database: ${db} (empty apart from fixtures)   server: ${BASE}\n`);
  return db;
}

const keysByStatus = async () => Object.fromEntries((await sql(`SELECT status, count(*)::int AS n FROM "LicenceInventory" GROUP BY status`)).map((r) => [r.status, r.n]));

async function main() {
  await preflight();
  const fixtureVariant = await one(`SELECT v.id, v.sku, p."sellingPriceCents" AS price FROM "ProductVariant" v JOIN "VariantPrice" p ON p."variantId" = v.id WHERE v."catalogueProductId" = $1`, [SLUG]);
  const fixtureCustomer = await one(`SELECT id, "emailVerifiedAt" IS NOT NULL AS verified FROM "Customer" WHERE email = $1`, [FIXTURE.customer]);
  eq({ sku: fixtureVariant?.sku, price: fixtureVariant?.price, verified: fixtureCustomer?.verified, keys: await keysByStatus() }, { sku: "FIXTURE-OFFICE-1", price: 4900, verified: true, keys: { available: 10 } }, "S0 fixtures: product at 49.00, verified customer, exactly 10 available synthetic keys");

  const b = await launch(9333);
  const adminBrowser = await launch(9334); // a second, separate browser profile: the administrator is a different person
  let adminSignedIn = false;
  const adminSignIn = async () => {
    if (adminSignedIn) return;
    await adminBrowser.goto(`${BASE}/admin/login`);
    await adminBrowser.waitFor(`document.querySelector('#admin-email')`, 60000, "admin sign-in form");
    await adminBrowser.fill("#admin-email", FIXTURE.admin);
    await adminBrowser.fill("#admin-password", FIXTURE.adminPassword);
    await adminBrowser.click("form button[type=submit]");
    await adminBrowser.waitFor(`location.pathname.startsWith('/admin') && location.pathname !== '/admin/login'`, 60000, "signed in to the console");
    adminSignedIn = true;
  };
  try {
    await b.send("Browser.grantPermissions", { origin: new URL(BASE).origin, permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] }).catch(() => {});
    await b.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});

    // The dev server can reload a page a few times while it compiles on first use: wait until a page stays up before testing.
    for (let i = 0; ; i++) {
      await b.goto(`${BASE}/products/${SLUG}`);
      await sleep(4500);
      if ((await b.js(`performance.now()`).catch(() => 0)) > 4000) break;
      if (i >= 6) throw new Error("the dev server never settled (page kept reloading)");
    }

    const addToBasket = async () => {
      await b.goto(`${BASE}/products/${SLUG}`);
      await b.waitFor(`[...document.querySelectorAll('button')].some(x => x.textContent.trim() === 'Add to basket' && !x.disabled)`, 60000, "Add to basket enabled");
      eq(await b.js(`[...document.querySelectorAll('button')].some(x => x.textContent.trim() === 'Buy now' && !x.disabled)`), true, "the product page offers an enabled Buy now button next to Add to basket");
      await b.clickText("Add to basket", "button");
      await b.waitFor(`document.querySelector('[aria-label^="Basket,"]')?.getAttribute('aria-label') === 'Basket, 1 item'`, 20000, "basket badge shows 1 item");
    };
    const badge = () => b.js(`document.querySelector('[aria-label^="Basket,"]')?.getAttribute('aria-label') ?? null`);
    const signIn = async () => {
      await b.goto(`${BASE}/login?next=/checkout`);
      await b.waitFor(`document.querySelector('input[type=email]')`);
      await b.fill("input[type=email]", FIXTURE.customer);
      await b.fill("input[type=password]", FIXTURE.customerPassword);
      await b.click("main form button[type=submit]");
      await b.waitFor(`location.pathname === '/checkout'`, 30000, "redirect to /checkout after sign-in");
    };
    const fillBilling = async () => {
      await b.waitFor(`document.querySelector('#country')`, 30000, "billing form");
      await b.waitFor(`document.querySelector('#country').options.length > 1`, 20000, "country options");
      await b.fill('input[name=name]', "Fixture Customer");
      await b.fill('input[name=line1]', "1 Fixture Street");
      await b.fill('input[name=city]', "Fixtureville");
      await b.fill('#country', "XX");
      await b.fill('input[name=phone]', "+971 50 123 4567");
    };
    const pressUntil = async (text, urlTest, label) => {
      for (let i = 0; i < 8; i++) {
        await b.clickText(text, "button").catch(() => {});
        try { await b.waitFor(urlTest, 4000, label); return; } catch { /* handlers not attached yet: press again */ }
      }
      throw new Error("timeout waiting for: " + label);
    };
    const boxes = () => b.js(`[...document.querySelectorAll('input[type=checkbox]')].map(c => ({ checked: c.checked, label: (c.closest('label')?.textContent ?? '').trim() }))`);
    const tickBoth = async () => { await b.js(`[...document.querySelectorAll('input[type=checkbox]')].forEach(c => { if (!c.checked) c.click(); })`); };
    const placeBtn = `[...document.querySelectorAll('button[type=submit]')].find(x => x.textContent.includes('Place order'))`;
    const summary = () => b.js(`Object.fromEntries([...document.querySelectorAll('dt')].map(dt => [dt.textContent.trim(), dt.nextElementSibling?.textContent.trim() ?? null]))`);
    const newestOrder = () => one(`SELECT id, "orderNumber", status, "paymentStatus", "fulfilmentStatus", "subtotalCents", "taxCents", "totalCents", currency, "customerId", "customerPhone" FROM "Order" ORDER BY "createdAt" DESC LIMIT 1`);
    const orderCount = async () => (await one(`SELECT count(*)::int AS n FROM "Order"`)).n;
    const reservedFor = async (orderId) => (await one(`SELECT count(*)::int AS n FROM "LicenceInventory" i JOIN "OrderItem" oi ON oi.id = i."reservedForOrderItemId" WHERE oi."orderId" = $1 AND i.status = 'reserved'`, [orderId])).n;
    const openCarts = () => sql(`SELECT c."customerId" IS NOT NULL AS owned, c."sessionTokenHash" IS NOT NULL AS anonymous, count(i.id)::int AS items, coalesce(sum(i.quantity),0)::int AS quantity, coalesce(max(i."unitPriceCents"),0)::int AS unit FROM "Cart" c LEFT JOIN "CartItem" i ON i."cartId" = c.id WHERE c.status = 'open' GROUP BY c.id, c."customerId", c."sessionTokenHash" ORDER BY owned`);
    const productName = "Fixture Office Suite";

    // =====================================================================================================================
    // S1  signed-out basket, sign-in gate, the basket follows the customer through sign-in
    // =====================================================================================================================
    await addToBasket();
    eq(await openCarts(), [{ owned: false, anonymous: true, items: 1, quantity: 1, unit: 4900 }], "S1 the signed-out basket is a SERVER cart: one open anonymous cart, 1 x the product at 49.00");
    await b.goto(`${BASE}/checkout`);
    await b.waitFor(`document.body.innerText.includes('Sign in to check out')`, 30000, "sign-in gate");
    let text = await b.text();
    has(text, productName, "S1 the signed-out checkout shows the basket contents");
    eq(await b.js(`!!(${placeBtn})`), false, "S1 there is no 'Place order' button for a signed-out visitor");
    eq(await orderCount(), 0, "S1 nothing was ordered");
    await signIn();
    await fillBilling();
    eq(await b.js(`location.pathname`), "/checkout", "S1 after sign-in the customer is on /checkout");
    has(await b.text(), productName, "S1 the basket contents came with the customer through sign-in");
    eq(await openCarts(), [{ owned: true, anonymous: false, items: 1, quantity: 1, unit: 4900 }], "S1 the anonymous cart was merged: a single open cart now belongs to the customer, still 1 x 49.00");

    // =====================================================================================================================
    // S2  tax preview, consent gating, pay, licence ready
    // =====================================================================================================================
    await b.waitFor(`document.body.innerText.includes('58.80')`, 30000, "tax preview total shown");
    let sum = await summary();
    eq({ Subtotal: sum.Subtotal, VAT: sum.VAT, Total: sum.Total }, { Subtotal: "€49.00", VAT: "€9.80", Total: "€58.80" }, "S2 the tax preview (fixture rule: 20% for country XX) is subtotal 49.00 + tax 9.80 = total 58.80");
    const bx = await boxes();
    // The terms label is followed by a link ("Terms of Sale") inside the same <label>, so the sentence from legal.ts must LEAD the label; the second is exact.
    eq([bx[0]?.label.startsWith(LEGAL.termsLabel), bx[1]?.label], [true, LEGAL.withdrawalLabel], "S2 the two consent boxes carry the wording defined in src/lib/legal.ts (terms sentence first, then its link)");
    has(await b.text(), LEGAL.withdrawalNotice, "S2 the withdrawal notice text from src/lib/legal.ts is displayed");
    eq(await b.js(`${placeBtn}.disabled`), true, "S2 'Place order' is disabled with no box ticked");
    await b.js(`document.querySelectorAll('input[type=checkbox]')[0].click()`);
    await sleep(300);
    eq({ boxes: (await boxes()).map((x) => x.checked), disabled: await b.js(`${placeBtn}.disabled`) }, { boxes: [true, false], disabled: true }, "S2 'Place order' stays disabled with only the terms box ticked");
    await tickBoth();
    await b.waitFor(`!${placeBtn}.disabled`, 10000, "place order enabled");
    eq({ boxes: (await boxes()).map((x) => x.checked), disabled: await b.js(`${placeBtn}.disabled`) }, { boxes: [true, true], disabled: false }, "S2 'Place order' becomes enabled only when both boxes are ticked");
    eq(await orderCount(), 0, "S2 ticking boxes creates nothing: still no order");
    await b.js(`${placeBtn}.click()`);
    await b.waitFor(`location.pathname === '/dev/fake-checkout'`, 30000, "redirect to the payment page");
    const order1 = await newestOrder();
    const item1 = await one(`SELECT id, "productName", sku, quantity, "unitPriceCents", "taxRateBps", "taxCents", "totalCents" FROM "OrderItem" WHERE "orderId" = $1`, [order1.id]);
    const pay1 = await sql(`SELECT provider, status, "amountCents", currency FROM "Payment" WHERE "orderId" = $1`, [order1.id]);
    eq({ n: await orderCount(), status: order1.status, payment: order1.paymentStatus, fulfilment: order1.fulfilmentStatus, sub: order1.subtotalCents, tax: order1.taxCents, total: order1.totalCents, cur: order1.currency, owner: order1.customerId === fixtureCustomer.id, phone: order1.customerPhone }, { n: 1, status: "payment_pending", payment: "pending", fulfilment: "unfulfilled", sub: 4900, tax: 980, total: 5880, cur: "EUR", owner: true, phone: "+971 50 123 4567" }, "S2 Place order created exactly one order for this customer: payment_pending, 49.00 + 9.80 = 58.80 EUR");
    eq({ name: item1.productName.startsWith(productName), sku: item1.sku, qty: item1.quantity, unit: item1.unitPriceCents, rate: item1.taxRateBps, tax: item1.taxCents, total: item1.totalCents }, { name: true, sku: "FIXTURE-OFFICE-1", qty: 1, unit: 4900, rate: 2000, tax: 980, total: 5880 }, "S2 the order line is a snapshot of what was sold: SKU, quantity 1, unit 49.00, 20% tax");
    eq(pay1, [{ provider: "fake", status: "pending", amountCents: 5880, currency: "EUR" }], "S2 exactly one payment was started, for the order total (58.80 EUR)");
    const consent = await one(`SELECT "termsVersion", "withdrawalAckVersion", "termsAcceptedAt" IS NOT NULL AS terms_at, "withdrawalAckAt" IS NOT NULL AS ack_at, "consentIpHash" FROM "Order" WHERE id = $1`, [order1.id]);
    eq({ t: consent.termsVersion, w: consent.withdrawalAckVersion, ta: consent.terms_at, wa: consent.ack_at, hashShape: /^[0-9a-f]{64}$/.test(consent.consentIpHash ?? "") }, { t: LEGAL.termsVersion, w: LEGAL.withdrawalVersion, ta: true, wa: true, hashShape: true }, "S2 the order recorded the CURRENT consent versions from legal.ts, both timestamps and a keyed hash (not a raw address)");
    eq(await reservedFor(order1.id), 1, "S2 exactly one licence key is held (reserved) for the order while payment is pending");
    const fakeUrl = new URL(BASE + (await b.url()));
    const payRow = await one(`SELECT "providerPaymentId" FROM "Payment" WHERE "orderId" = $1`, [order1.id]);
    eq({ order: fakeUrl.searchParams.get("order"), payment: fakeUrl.searchParams.get("payment") }, { order: order1.orderNumber, payment: payRow.providerPaymentId }, "S2 the payment page was opened for THIS order and THIS payment (as stored in the database)");
    await b.waitFor(`document.body.innerText.includes(${JSON.stringify("Pay for order " + order1.orderNumber)})`, 30000, "payment page heading");
    has(await b.text(), `Pay for order ${order1.orderNumber}`, "S2 the payment page heading names the order number");
    await pressUntil("Pay successfully", `location.pathname === '/checkout/return'`, "return page");
    // Manual-only fulfilment: payment is NOT delivery. The customer is told the team checks the order; nothing is assigned or emailed as ready.
    await b.waitFor(`document.body.innerText.includes('Payment received')`, 60000, "payment received message (awaiting team review)");
    const retUrl = new URL(BASE + (await b.url()));
    eq({ path: retUrl.pathname, order: retUrl.searchParams.get("order") }, { path: "/checkout/return", order: order1.id }, "S2 the customer returns to /checkout/return for the same order");
    has(await b.text(), "Our team checks each order before the licence is released", "S2 the return page says the team reviews the order before the licence is released");
    lacks(await b.text(), "Your licence is ready", "S2 the return page does NOT claim the licence is ready");
    const paid1 = await newestOrder();
    eq({ payment: paid1.paymentStatus, fulfilment: paid1.fulfilmentStatus }, { payment: "paid", fulfilment: "unfulfilled" }, "S2 database: the order is paid and awaiting team review (unfulfilled)");
    eq((await sql(`SELECT status FROM "Payment" WHERE "orderId" = $1`, [order1.id])).map((r) => r.status), ["paid"], "S2 database: the payment is paid");
    eq({ assignments: (await one(`SELECT count(*)::int AS n FROM "LicenceAssignment"`)).n, held: await reservedFor(order1.id), keys: await keysByStatus() }, { assignments: 0, held: 1, keys: { available: 9, reserved: 1 } }, "S2 database: payment assigned NO licence; the one key is still only held for the order");
    const earlyMail = await sql(`SELECT template FROM "EmailOutbox" WHERE "orderId" = $1`, [order1.id]);
    check(!earlyMail.some((m) => /licen[cs]e/i.test(m.template)), "S2 no licence-ready email was queued by the payment", JSON.stringify(earlyMail));
    // STAFF step: an administrator (separate browser) explicitly selects the held key and approves, through the real endpoint the console uses.
    await adminSignIn();
    const item1Key = (await sql(`SELECT id FROM "LicenceInventory" WHERE "reservedForOrderItemId" = $1`, [item1.id]))[0].id;
    const approval = await adminBrowser.js(`fetch('/api/fulfilment', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ orderId: ${JSON.stringify(order1.id)}, keys: { ${JSON.stringify(item1.id)}: [${JSON.stringify(item1Key)}] } }) }).then(async r => ({ status: r.status }))`);
    eq(approval.status, 200, "S2 the administrator's explicit selection and approval is accepted");
    const done1 = await newestOrder();
    eq({ status: done1.status, payment: done1.paymentStatus, fulfilment: done1.fulfilmentStatus }, { status: "fulfilled", payment: "paid", fulfilment: "fulfilled" }, "S2 database: after staff approval the order is fulfilled");
    const assign1 = await one(`SELECT a.id, a."inventoryId", a."deliveredAt" IS NULL AS undelivered, a."assignedBy", i.status, i."keyCiphertext" FROM "LicenceAssignment" a JOIN "LicenceInventory" i ON i.id = a."inventoryId" JOIN "OrderItem" oi ON oi.id = a."orderItemId" WHERE oi."orderId" = $1`, [order1.id]);
    eq({ key: assign1.inventoryId === item1Key, undelivered: assign1.undelivered, status: assign1.status, staff: !!assign1.assignedBy, keys: await keysByStatus() }, { key: true, undelivered: true, status: "assigned", staff: true, keys: { available: 9, assigned: 1 } }, "S2 database: exactly the key staff selected is assigned, attributed to staff and not yet delivered; 9 remain available");
    const mail1 = await sql(`SELECT template, "toEmail", "textBody", "htmlBody" FROM "EmailOutbox" WHERE "orderId" = $1`, [order1.id]);
    const custMail1 = mail1.filter((m) => m.template !== "team_new_order");
    check(custMail1.length >= 1 && custMail1.every((m) => m.toEmail === FIXTURE.customer), "S2 a notification for this order was queued (outbox) for the customer", JSON.stringify(mail1.map((m) => [m.template, m.toEmail])));
    eq(mail1.filter((m) => m.template === "team_new_order").map((m) => m.toEmail), ["sales@tresbizztech.com"], "S2 exactly one team notification was queued, to the Sales mailbox");
    const plain1 = decryptV1(assign1.keyCiphertext);
    check(mail1.every((m) => !(m.textBody ?? "").includes(plain1) && !(m.htmlBody ?? "").includes(plain1)), "S2 no queued email contains the licence key");

    // =====================================================================================================================
    // S3  cancel at the provider: the basket comes back, the unpaid order is left for the stale-payment job
    // =====================================================================================================================
    await addToBasket();
    await b.goto(`${BASE}/checkout`);
    await fillBilling(); await tickBoth();
    await b.waitFor(`!${placeBtn}.disabled`, 30000, "place order enabled (S3)");
    await b.js(`${placeBtn}.click()`);
    await b.waitFor(`location.pathname === '/dev/fake-checkout'`, 30000, "payment page (S3)");
    const order3 = await newestOrder();
    await pressUntil("Cancel and go back", `location.pathname === '/checkout' && location.search.includes('cancelled=')`, "cancel return");
    await b.waitFor(`document.body.innerText.includes('Payment was cancelled')`, 30000, "cancel notice");
    await b.waitFor(`document.body.innerText.includes('${productName}')`, 30000, "basket restored on screen");
    eq(new URL(BASE + (await b.url())).searchParams.get("cancelled"), order3.id, "S3 the cancel return names the order that was abandoned");
    eq(await badge(), "Basket, 1 item", "S3 the basket badge shows 1 item again");
    eq((await openCarts()).map((c) => ({ owned: c.owned, items: c.items, quantity: c.quantity })), [{ owned: true, items: 1, quantity: 1 }], "S3 database: the customer's open cart holds 1 x the product again");
    const after3 = await one(`SELECT status, "paymentStatus" FROM "Order" WHERE id = $1`, [order3.id]);
    eq(after3, { status: "payment_pending", paymentStatus: "pending" }, "S3 the abandoned order stays payment_pending (documented: the stale-payment job settles it)");
    eq(await orderCount(), 2, "S3 two orders exist in total (the paid one and the abandoned one)");

    // =====================================================================================================================
    // S4  declined card, then try again
    // =====================================================================================================================
    await fillBilling(); await tickBoth();
    await b.waitFor(`!${placeBtn}.disabled`, 30000, "place order enabled (S4)");
    await b.js(`${placeBtn}.click()`);
    await b.waitFor(`location.pathname === '/dev/fake-checkout'`, 30000, "payment page (S4)");
    const order4 = await newestOrder();
    check(order4.id !== order3.id, "S4 a new order was created for the new attempt (the abandoned one was not reused)");
    await pressUntil("Simulate a declined card", `document.body.innerText.includes("The payment didn't go through")`, "payment failed message");
    eq(new URL(BASE + (await b.url())).searchParams.get("order"), order4.id, "S4 the failure page is for the declined order");
    const failed4 = await one(`SELECT o.status, o."paymentStatus", (SELECT string_agg(p.status::text, ',') FROM "Payment" p WHERE p."orderId" = o.id) AS pay FROM "Order" o WHERE o.id = $1`, [order4.id]);
    eq(failed4, { status: "failed", paymentStatus: "failed", pay: "failed" }, "S4 database: the declined order and its payment are failed");
    eq(await reservedFor(order4.id), 0, "S4 the key held for the declined order was released");
    await b.clickText("Try again", "button");
    await b.waitFor(`location.pathname === '/checkout' && document.body.innerText.includes('${productName}') && document.querySelector('#country')`, 30000, "back at checkout with the basket");
    eq(await badge(), "Basket, 1 item", "S4 'Try again' restored the basket (badge shows 1 item)");
    eq((await openCarts()).map((c) => ({ owned: c.owned, items: c.items })), [{ owned: true, items: 1 }], "S4 database: one open cart with the product");

    // =====================================================================================================================
    // S5  triple click on Place order: exactly one order and one payment
    // =====================================================================================================================
    const before5 = await orderCount();
    await fillBilling(); await tickBoth();
    await b.waitFor(`!${placeBtn}.disabled`, 30000, "place order enabled (S5)");
    await b.js(`(() => { const x = ${placeBtn}; x.click(); x.click(); x.click(); })()`);
    await b.waitFor(`location.pathname === '/dev/fake-checkout'`, 30000, "payment page (S5)");
    await sleep(1500);
    const order5 = await newestOrder();
    eq({ orders: (await orderCount()) - before5, payments: (await one(`SELECT count(*)::int AS n FROM "Payment" WHERE "orderId" = $1`, [order5.id])).n, held: await reservedFor(order5.id) }, { orders: 1, payments: 1, held: 1 }, "S5 three rapid clicks made exactly one order, one payment and held exactly one key");
    await pressUntil("Cancel and go back", `location.pathname === '/checkout' && document.querySelector('#country')`, "back from the payment page (S5)");

    // =====================================================================================================================
    // S6  a price moves between the quote and Place order
    // =====================================================================================================================
    await b.waitFor(`document.body.innerText.includes('${productName}')`, 30000);
    await fillBilling(); await tickBoth();
    await b.waitFor(`!${placeBtn}.disabled`, 30000, "place order enabled (S6)");
    const before6 = await orderCount();
    await sql(`UPDATE "VariantPrice" SET "sellingPriceCents" = 5900 WHERE "variantId" = $1`, [fixtureVariant.id]);
    await b.js(`${placeBtn}.click()`);
    await b.waitFor(`document.body.innerText.includes('A price changed')`, 30000, "price changed message");
    has(await b.text(), "A price changed", "S6 the customer is told a price changed");
    eq(await orderCount(), before6, "S6 no order was created at the old price");
    eq(await b.js(`${placeBtn}.disabled`), true, "S6 'Place order' is blocked until the customer accepts the new price");
    await b.clickText("Update my basket to the current prices", "button");
    await b.waitFor(`document.body.innerText.includes('70.80')`, 30000, "new total shown");
    sum = await summary();
    eq({ Subtotal: sum.Subtotal, VAT: sum.VAT, Total: sum.Total }, { Subtotal: "€59.00", VAT: "€11.80", Total: "€70.80" }, "S6 after accepting, the summary is 59.00 + 11.80 tax = 70.80 (server prices, not the browser's)");
    eq((await openCarts()).map((c) => c.unit), [5900], "S6 database: the cart line was re-priced to 59.00");
    await sql(`UPDATE "VariantPrice" SET "sellingPriceCents" = 4900 WHERE "variantId" = $1`, [fixtureVariant.id]);

    // =====================================================================================================================
    // S7  stock runs out between the quote and Place order
    // =====================================================================================================================
    await b.goto(`${BASE}/checkout`);
    await fillBilling();
    await b.waitFor(`document.body.innerText.includes('Update my basket to the current prices')`, 30000, "price notice (S7 setup)");
    await b.clickText("Update my basket to the current prices", "button");
    await tickBoth();
    await b.waitFor(`!${placeBtn}.disabled`, 30000, "place order enabled (S7)");
    const before7 = await orderCount();
    const availableBefore = (await keysByStatus()).available;
    await sql(`UPDATE "LicenceInventory" SET status = 'invalid' WHERE status = 'available'`);
    await b.js(`${placeBtn}.click()`);
    await b.waitFor(`document.body.innerText.includes('just sold out')`, 30000, "sold-out message");
    has(await b.text(), "just sold out", "S7 the customer is told a product just sold out");
    eq({ orders: (await orderCount()) - before7, pendingLeft: (await one(`SELECT count(*)::int AS n FROM "Order" WHERE status = 'pending'`)).n }, { orders: 0, pendingLeft: 0 }, `S7 no order (not even a half-created one) exists after the refusal [${availableBefore} keys had been available]`);
    await sql(`UPDATE "LicenceInventory" SET status = 'available' WHERE status = 'invalid'`);

    // =====================================================================================================================
    // S8  customer side: the paid order, reveal, copy, hide, and that nobody else can get the key
    // =====================================================================================================================
    const card = (num) => `[...document.querySelectorAll('li')].find(li => li.querySelector('h3')?.textContent.includes(${JSON.stringify(num)}))`;
    await b.goto(`${BASE}/account/orders`);
    await b.waitFor(`${card(order1.orderNumber)}`, 30000, "the paid order is listed");
    const shownOrders = await b.js(`[...document.querySelectorAll('li h3')].map(h => h.textContent.trim()).filter(t => t.startsWith('Order '))`);
    for (const o of await sql(`SELECT "orderNumber" FROM "Order"`)) check(shownOrders.includes(`Order ${o.orderNumber}`), `S8 the customer's order list includes ${o.orderNumber}`, JSON.stringify(shownOrders));
    const cardText1 = await b.js(`${card(order1.orderNumber)}.innerText`);
    has(cardText1, "€58.80", "S8 the paid order's card shows the amount charged (58.80)");
    has(cardText1, "1 item", "S8 the paid order's card shows 1 item");
    await b.js(`[...${card(order1.orderNumber)}.querySelectorAll('button')].find(x => x.textContent.trim() === 'View licences').click()`);
    await b.waitFor(`${card(order1.orderNumber)}.innerText.includes('Show licence key')`, 30000, "licence line loaded");
    has(await b.js(`${card(order1.orderNumber)}.innerText`), "Ready", "S8 before revealing, the licence is shown as Ready (not yet delivered)");
    eq((await one(`SELECT count(*)::int AS n FROM "LicenceAccessLog" WHERE action = 'reveal'`)).n, 0, "S8 database: nothing has been revealed yet, so no reveal is logged");
    lacks(await b.js(`document.documentElement.outerHTML`), plain1, "S8 the key is not in the page before the customer asks for it");

    await b.js(`[...${card(order1.orderNumber)}.querySelectorAll('button')].find(x => x.textContent.trim() === 'Show licence key').click()`);
    await b.waitFor(`${card(order1.orderNumber)}.querySelector('p.font-mono')`, 30000, "key shown");
    const shown = await b.js(`${card(order1.orderNumber)}.querySelector('p.font-mono').textContent.trim()`);
    eq(shown, plain1, "S8 the key shown to the customer EQUALS the key decrypted independently from the inventory row assigned to this order's line");
    check(/^FIXTURE-DEV0-ONLY-\d{4}$/.test(shown), "S8 the shown key has the synthetic fixture format", shown);
    check(!assign1.keyCiphertext.includes(shown), "S8 the stored value is ciphertext: it does not contain the key");
    has(await b.js(`${card(order1.orderNumber)}.innerText`), "Delivered", "S8 after revealing, the licence shows as Delivered");
    const afterReveal = await one(`SELECT i.status, a."deliveredAt" IS NOT NULL AS delivered FROM "LicenceAssignment" a JOIN "LicenceInventory" i ON i.id = a."inventoryId" WHERE a.id = $1`, [assign1.id]);
    eq(afterReveal, { status: "delivered", delivered: true }, "S8 database: the inventory key and its assignment are marked delivered");
    eq(await sql(`SELECT action, "customerId" = $2 AS by_customer, "orderId" = $3 AS for_order, "assignmentId" = $1 AS for_assignment FROM "LicenceAccessLog" WHERE action = 'reveal'`, [assign1.id, fixtureCustomer.id, order1.id]), [{ action: "reveal", by_customer: true, for_order: true, for_assignment: true }], "S8 database: exactly one audited reveal, by this customer, for this order and licence");

    // copy: the real clipboard when the browser lets us read it, the exact value handed to the clipboard API otherwise
    await b.js(`(() => { window.__written = []; const w = navigator.clipboard.writeText.bind(navigator.clipboard); navigator.clipboard.writeText = (t) => { window.__written.push(t); return w(t); }; })()`);
    await b.js(`[...${card(order1.orderNumber)}.querySelectorAll('button')].find(x => x.textContent.trim() === 'Copy').click()`);
    await b.waitFor(`${card(order1.orderNumber)}.innerText.includes('Copied')`, 10000, "Copied confirmation");
    eq(await b.js(`window.__written`), [plain1], "S8 'Copy' handed exactly the key to the clipboard API (once)");
    has(await b.js(`${card(order1.orderNumber)}.innerText`), "Copied", "S8 the button confirms 'Copied'");
    const clip = await b.js(`navigator.clipboard.readText().then(t => ({ ok: true, t }), e => ({ ok: false, e: String(e) }))`);
    if (clip.ok) eq(clip.t, plain1, "S8 the system clipboard now contains exactly the key");
    else skip(`S8 reading the system clipboard back is not possible in this headless browser (${clip.e}); only the value passed to the clipboard API was verified`);

    await b.js(`[...${card(order1.orderNumber)}.querySelectorAll('button')].find(x => x.textContent.trim() === 'Hide').click()`);
    await b.waitFor(`!${card(order1.orderNumber)}.querySelector('p.font-mono')`, 10000, "key hidden");
    lacks(await b.js(`document.documentElement.outerHTML`), plain1, "S8 'Hide' removes the key from the page entirely");
    await b.goto(`${BASE}/account/orders`);
    await b.waitFor(`${card(order1.orderNumber)}`, 30000, "orders reloaded");
    await b.js(`[...${card(order1.orderNumber)}.querySelectorAll('button')].find(x => x.textContent.trim() === 'View licences').click()`);
    await b.waitFor(`${card(order1.orderNumber)}.innerText.includes('Delivered')`, 30000, "licence line after reload");
    lacks(await b.js(`document.documentElement.outerHTML`), plain1, "S8 after a reload the key is not in the page: it is only ever returned by an explicit reveal");
    await b.js(`[...${card(order1.orderNumber)}.querySelectorAll('button')].find(x => x.textContent.trim() === 'Show licence key').click()`);
    await b.waitFor(`${card(order1.orderNumber)}.querySelector('p.font-mono')`, 30000, "key shown again");
    eq(await b.js(`${card(order1.orderNumber)}.querySelector('p.font-mono').textContent.trim()`), plain1, "S8 revealing again returns the same key (the order keeps its one key)");
    eq((await one(`SELECT count(*)::int AS n FROM "LicenceAccessLog" WHERE action = 'reveal'`)).n, 2, "S8 database: each reveal is logged (now 2)");
    eq((await one(`SELECT count(*)::int AS n FROM "LicenceAssignment"`)).n, 1, "S8 database: the customer still holds exactly one assignment (no second key was handed out)");

    // other people must not get the key (HTTP level, against the same running server)
    const post = (path, o = {}) => fetch(BASE + path, { method: "POST", redirect: "manual", headers: { origin: new URL(BASE).origin, "content-type": "application/json", ...(o.cookie ? { cookie: o.cookie } : {}) }, body: JSON.stringify(o.body ?? {}) });
    const reg = await post("/api/auth/register", { body: { email: "intruder@example.test", name: "Other Customer", password: "correct horse battery staple" } });
    const intruderCookie = reg.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    must(reg.status === 201 && intruderCookie, "S8 a second, unrelated customer account could be created for the access test", `status ${reg.status}`);
    const revealPath = `/api/orders/${order1.id}/licences/${assign1.id}/reveal`;
    const asIntruder = await post(revealPath, { cookie: intruderCookie });
    const intruderBody = await asIntruder.text();
    eq(asIntruder.status, 404, "S8 another customer asking to reveal this licence is refused (404: it does not exist for them)");
    lacks(intruderBody, plain1, "S8 …and the response does not contain the key");
    const anon = await post(revealPath);
    eq(anon.status, 401, "S8 a visitor with no session is refused (401)");
    lacks(await anon.text(), plain1, "S8 …and the response does not contain the key");
    const intruderOrder = await fetch(`${BASE}/api/orders/${order1.id}`, { headers: { cookie: intruderCookie } });
    eq(intruderOrder.status, 404, "S8 another customer cannot read this order either (404)");
    const intruderList = await fetch(`${BASE}/api/orders/${order1.id}/licences`, { headers: { cookie: intruderCookie } });
    check([403, 404].includes(intruderList.status), "S8 another customer cannot list this order's licences (403/404)", `status ${intruderList.status}`);
    lacks(await intruderList.text(), plain1, "S8 …and that response does not contain the key");
    const denied = await one(`SELECT count(*)::int AS n FROM "LicenceAccessLog" l JOIN "Customer" c ON c.id = l."customerId" WHERE c.email = 'intruder@example.test' AND l.action = 'reveal_denied'`);
    check(denied.n >= 1, "S8 database: the refused reveal attempt was recorded against the other customer", JSON.stringify(denied));
    eq((await one(`SELECT count(*)::int AS n FROM "LicenceAccessLog" WHERE action = 'reveal'`)).n, 2, "S8 database: the refused attempts did not add a successful reveal");
    // customer sessions are not administrator sessions
    const adminApiAsCustomer = await b.js(`fetch('/api/admin/orders').then(async r => ({ status: r.status, body: await r.text() }))`);
    eq(adminApiAsCustomer.status, 403, "S8 the signed-in customer's session is refused by the administrator API (403: signed in, but not an administrator)");
    check(!adminApiAsCustomer.body.includes(order1.orderNumber) && !adminApiAsCustomer.body.includes(FIXTURE.customer), "S8 …and that refusal carries no order data");
    await b.goto(`${BASE}/admin/orders`);
    await b.waitFor(`location.pathname === '/admin/login'`, 30000, "redirected to admin sign-in");
    eq(await b.js(`location.pathname`), "/admin/login", "S8 the customer's browser is redirected to the administrator sign-in page, not shown /admin/orders");

    // =====================================================================================================================
    // S9  administrator side (a separate browser): find the order, see statuses, verify the licence without ever seeing the key
    // =====================================================================================================================
    const a = adminBrowser;
    await adminSignIn();
    check(!(await a.url()).startsWith("/admin/login"), "S9 the administrator signed in and reached the console", await a.url());

    await a.goto(`${BASE}/admin/orders`);
    await a.waitFor(`document.querySelector('input[type=search][name=q]')`, 60000, "orders search box");
    await a.fill("input[type=search][name=q]", order1.orderNumber);
    await a.js(`document.querySelector('input[type=search][name=q]').form.requestSubmit()`);
    await a.waitFor(`location.search.includes('q=') && document.body.innerText.includes(${JSON.stringify(order1.orderNumber)})`, 30000, "search result");
    const rows = await a.js(`[...document.querySelectorAll('tbody tr')].map(r => r.innerText.replace(/\\s+/g, ' ').trim())`);
    eq(rows.length, 1, "S9 searching for the order number finds exactly one order");
    has(rows[0], order1.orderNumber, "S9 the result row is that order");
    has(rows[0], FIXTURE.customer, "S9 the row shows the customer");
    await a.js(`[...document.querySelectorAll('tbody a')].find(x => x.textContent.includes(${JSON.stringify(order1.orderNumber)})).click()`);
    await a.waitFor(`location.pathname === '/admin/orders/${order1.id}'`, 30000, "order page");
    await a.waitFor(`document.body.innerText.includes('Status history') && document.body.innerText.includes(${JSON.stringify("Order " + order1.orderNumber)})`, 60000, "order page content loaded");
    const aText = await a.text();
    eq(await a.js(`location.pathname`), `/admin/orders/${order1.id}`, "S9 the link opens this order's page");
    has(aText, `Order ${order1.orderNumber}`, "S9 the page title is this order");
    has(aText, "Payment: Paid", "S9 the page shows payment status Paid");
    has(aText, "Fulfilment: Fulfilled", "S9 the page shows fulfilment status Fulfilled");
    const aSum = await a.js(`Object.fromEntries([...document.querySelectorAll('dt')].map(dt => [dt.textContent.trim().replace(/\\s*\\(.*$/, ''), dt.nextElementSibling?.textContent.trim() ?? null]))`);
    eq({ Subtotal: aSum.Subtotal, Tax: aSum.Tax, Total: aSum.Total }, { Subtotal: "€49.00", Tax: "€9.80", Total: "€58.80" }, "S9 the order totals match what the customer was charged (49.00 + 9.80 = 58.80)");
    has(aText, "FIXTURE-OFFICE-1", "S9 the line item shows the SKU as sold");
    has(aText, FIXTURE.customer, "S9 the page shows the customer's account");
    has(aText, LEGAL.termsVersion, "S9 the page shows the terms version the customer accepted");
    has(aText, LEGAL.withdrawalVersion, "S9 the page shows the withdrawal notice version the customer acknowledged");
    const lineCells = await a.js(`[...document.querySelectorAll('tbody tr')].map(r => r.innerText.replace(/\\s+/g, ' ').trim())`);
    check(lineCells.some((c) => c.includes("1 live") && c.includes("1 revealed")), "S9 the licences column shows 1 live and 1 revealed (the customer revealed it in S8)", JSON.stringify(lineCells));
    check(aText.toLowerCase().includes("fake") && aText.includes("€58.80"), "S9 the payments panel lists the payment (provider fake, 58.80)");
    lacks(aText, plain1, "S9 the plaintext key is NOT on the administrator's order page");
    lacks(await a.js(`document.documentElement.outerHTML`), plain1, "S9 …nor anywhere in that page's HTML");

    // the administrator sees each order's TRUE state (not a hard-coded one): compare the page with the database for every order
    for (const o of await sql(`SELECT id, "orderNumber", status, "paymentStatus", "fulfilmentStatus" FROM "Order" ORDER BY "createdAt"`)) {
      await a.goto(`${BASE}/admin/orders/${o.id}`);
      await a.waitFor(`document.body.innerText.includes(${JSON.stringify("Order " + o.orderNumber)})`, 30000, `admin page ${o.orderNumber}`);
      const t = (await a.text()).toLowerCase();
      const human = (s) => s.replace(/_/g, " ").toLowerCase();
      check(t.includes(`payment: ${human(o.paymentStatus)}`) && t.includes(`fulfilment: ${human(o.fulfilmentStatus)}`), `S9 ${o.orderNumber}: the admin page shows Payment: ${human(o.paymentStatus)} / Fulfilment: ${human(o.fulfilmentStatus)} as in the database`);
    }

    // licence verification in the console: the assignment is visible, the key never is
    await a.goto(`${BASE}/admin/licences/assignments`);
    await a.waitFor(`document.body.innerText.includes(${JSON.stringify(order1.orderNumber)})`, 30000, "assignments list");
    const arow = await a.js(`([...document.querySelectorAll('tbody tr')].find(r => r.innerText.includes(${JSON.stringify(order1.orderNumber)})) ?? {innerText: ''}).innerText.replace(/\\s+/g, ' ').trim()`);
    has(arow, order1.orderNumber, "S9 the licence assignments list has a row for this order");
    has(arow, assign1.inventoryId.slice(0, 10), "S9 …naming the inventory entry that DB says was assigned");
    has(arow, "Delivered", "S9 …in state Delivered (matches the customer's reveal)");
    lacks(await a.text(), plain1, "S9 the assignments page does not show the key");
    await a.goto(`${BASE}/admin/licences/${assign1.inventoryId}`);
    await a.waitFor(`document.body.innerText.includes('Licence key')`, 30000, "licence key page");
    const lText = await a.text();
    has(lText, "Delivered", "S9 the licence key page shows the key's state: Delivered");
    has(lText, "••••••••", "S9 the key itself is masked (••••••••)");
    has(lText, order1.orderNumber, "S9 the licence key's order history names this order");
    lacks(lText, plain1, "S9 the licence key page does not contain the plaintext key");
    lacks(await a.js(`document.documentElement.outerHTML`), plain1, "S9 …nor anywhere in its HTML");
    // the administrator API, called with the administrator's own session, must not leak the key or its ciphertext either
    for (const path of [`/api/admin/licences/${assign1.inventoryId}`, `/api/admin/orders/${order1.id}`, `/api/admin/licence-assignments`, `/api/admin/licences`]) {
      const r = await a.js(`fetch(${JSON.stringify(path)}).then(async r => ({ status: r.status, body: await r.text() }))`);
      check(r.status === 200, `S9 admin API ${path} answers 200 to the administrator`, `status ${r.status}`);
      check(!r.body.includes(plain1) && !r.body.includes(assign1.keyCiphertext), `S9 admin API ${path} contains neither the plaintext key nor its ciphertext`);
    }
    // an administrator is not a customer: the customer reveal endpoint refuses the administrator's session
    const adminReveal = await a.js(`fetch(${JSON.stringify(revealPath)}, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).then(async r => ({ status: r.status, body: await r.text() }))`);
    check([401, 403, 404].includes(adminReveal.status) && !adminReveal.body.includes(plain1), "S9 the administrator's session cannot use the customer reveal endpoint to obtain the key", JSON.stringify({ status: adminReveal.status }));

    // =====================================================================================================================
    const passed = results.filter((r) => r.ok).length;
    console.log(`\n${passed}/${results.length} checks passed, ${results.length - passed} failed, ${skips.length} skipped`);
    for (const s of skips) console.log(`  skipped: ${s}`);
    const MIN_CHECKS = Number(process.env.E2E_MIN_CHECKS ?? 0);
    if (results.length < MIN_CHECKS) { console.log(`FAIL  only ${results.length} checks ran; at least ${MIN_CHECKS} are expected (a scenario was skipped?)`); process.exitCode = 1; }
  } catch (e) {
    console.log("ERROR", e.message);
    console.log("CUSTOMER URL:", await b.url().catch(() => "?"));
    console.log("CUSTOMER TEXT:", (await b.text().catch(() => "")).slice(0, 800));
    console.log("ADMIN URL:", await adminBrowser.url().catch(() => "?"));
    console.log("LOGS:", b.logs.slice(-8).join("\n"));
    await b.screenshot("e2e-fail.png").catch(() => {});
    process.exitCode = 1;
  } finally {
    await b.close();
    await adminBrowser.close();
  }
}

await main().catch((e) => { console.log("ERROR", e.message); process.exitCode = 1; });

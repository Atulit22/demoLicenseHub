import pg from "pg";
import { launch } from "./cdp.mjs";

const BASE = process.env.E2E_BASE ?? "http://localhost:3217";
const DB = process.env.E2E_DB_URL;
const results = [];
const check = (cond, msg) => { results.push([!!cond, msg]); console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); if (!cond) process.exitCode = 1; };
const sql = async (text, values) => { const c = new pg.Client({ connectionString: DB }); await c.connect(); try { return (await c.query(text, values)).rows; } finally { await c.end(); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const b = await launch(9333);
try {
  const addToBasket = async () => {
    await b.goto(`${BASE}/products/fixture-office-suite`);
    await b.waitFor(`[...document.querySelectorAll('button')].some(x => x.textContent.trim() === 'Add to basket' && !x.disabled)`, 60000, "Add to basket enabled");
    await b.clickText("Add to basket", "button");
    await b.waitFor(`document.querySelector('[aria-label^="Basket,"]')?.getAttribute('aria-label') === 'Basket, 1 item'`, 20000, "badge 1 item");
  };
  const signIn = async () => {
    await b.goto(`${BASE}/login?next=/checkout`);
    await b.waitFor(`document.querySelector('input[type=email]')`);
    await b.fill("input[type=email]", "fixture-customer@example.test");
    await b.fill("input[type=password]", "fixture-customer-dev-password");
    await b.click("main form button[type=submit]");
    await b.waitFor(`location.pathname === '/checkout'`, 30000, "redirect to /checkout");
  };
  const fillBilling = async () => {
    await b.waitFor(`document.querySelector('#country')`, 30000, "billing form");
    await b.waitFor(`document.querySelector('#country').options.length > 1`, 20000, "country options");
    await b.fill('input[name=name]', "Fixture Customer");
    await b.fill('input[name=line1]', "1 Fixture Street");
    await b.fill('input[name=city]', "Fixtureville");
    await b.fill('#country', "XX");
  };
  const pressUntil = async (text, urlTest, label) => {
    for (let i = 0; i < 8; i++) {
      await b.clickText(text, "button").catch(() => {});
      try { await b.waitFor(urlTest, 4000, label); return; } catch { /* handlers not attached yet: press again */ }
    }
    throw new Error("timeout waiting for: " + label);
  };
  const tickBoth = async () => { await b.js(`[...document.querySelectorAll('input[type=checkbox]')].forEach(c => { if (!c.checked) c.click(); })`); };
  const placeBtn = `[...document.querySelectorAll('button[type=submit]')].find(x => x.textContent.includes('Place order'))`;

  // ---------- S1: signed out, basket from the product page, sign-in gate, merge on sign-in ----------
  await addToBasket();
  await b.goto(`${BASE}/checkout`);
  await b.waitFor(`document.body.innerText.includes('Sign in to check out')`, 30000, "sign-in gate");
  check((await b.text()).includes("Fixture Office Suite"), "S1 signed-out checkout shows the basket and a sign-in gate");
  await signIn();
  await fillBilling();
  check((await b.text()).includes("Fixture Office Suite"), "S1 the basket came with the customer through sign-in (server merge)");

  // ---------- S2: tax preview, consent gating, pay, licence ready ----------
  await b.waitFor(`document.body.innerText.includes('€58.80') || document.body.innerText.includes('58.80')`, 30000, "tax preview total");
  const t = await b.text();
  check(/9\.80/.test(t) && /58\.80/.test(t), "S2 tax preview shows tax 9.80 and total 58.80 (20% fake rule on 49.00)");
  check(await b.js(`${placeBtn}.disabled`), "S2 Place order is disabled until both consent boxes are ticked");
  await tickBoth();
  await b.waitFor(`!${placeBtn}.disabled`, 10000, "place order enabled");
  check(true, "S2 Place order enables after both boxes are ticked");
  await b.js(`${placeBtn}.click()`);
  await b.waitFor(`location.pathname === '/dev/fake-checkout'`, 30000, "redirect to fake payment page");
  check(true, "S2 Place order creates the order and redirects to the payment page");
  const orders1 = await sql(`SELECT "orderNumber", status, "paymentStatus", "termsVersion", "withdrawalAckVersion", "consentIpHash" IS NOT NULL AS ip, "totalCents" FROM "Order"`);
  check(orders1.length === 1 && orders1[0].status === "payment_pending" && orders1[0].totalCents === 5880, `S2 one order, payment_pending, total 5880 (got ${JSON.stringify(orders1)})`);
  check(orders1[0].termsVersion?.startsWith("placeholder") && orders1[0].ip === true, "S2 the order recorded the consent versions and a connection hash");
  await pressUntil("Pay successfully", `location.pathname === '/checkout/return'`, "return page");
  await b.waitFor(`document.body.innerText.includes('Your licence is ready')`, 60000, "licence ready");
  check(true, "S2 the return page reports 'Your licence is ready' after payment");
  const o2 = await sql(`SELECT status, "paymentStatus", "fulfilmentStatus" FROM "Order"`);
  check(o2[0].paymentStatus === "paid" && o2[0].fulfilmentStatus === "fulfilled", `S2 order is paid and fulfilled in the database (${JSON.stringify(o2[0])})`);
  const stock2 = await sql(`SELECT status, count(*)::int AS n FROM "LicenceInventory" GROUP BY status ORDER BY status`);
  check(stock2.find((s) => s.status === "assigned")?.n === 1, `S2 exactly one key was assigned (${JSON.stringify(stock2)})`);

  // ---------- S3: cancel at the provider: basket intact ----------
  await addToBasket();
  await b.goto(`${BASE}/checkout`);
  await fillBilling(); await tickBoth();
  await b.waitFor(`!${placeBtn}.disabled`, 30000, "place order enabled (S3)");
  await b.js(`${placeBtn}.click()`);
  await b.waitFor(`location.pathname === '/dev/fake-checkout'`, 30000, "fake page (S3)");
  await pressUntil("Cancel and go back", `location.pathname === '/checkout' && location.search.includes('cancelled=')`, "cancel return");
  await b.waitFor(`document.body.innerText.includes('Payment was cancelled')`, 30000, "cancel notice");
  await b.waitFor(`document.body.innerText.includes('Fixture Office Suite')`, 30000, "basket restored");
  check(true, "S3 cancelling at the provider returns to checkout with the basket intact and a notice");
  const o3 = await sql(`SELECT status FROM "Order" ORDER BY "createdAt"`);
  check(o3.length === 2 && o3[1].status === "payment_pending", `S3 the abandoned order stays payment_pending for the stale-payment job (${JSON.stringify(o3)})`);

  // ---------- S4: declined card, then try again ----------
  await fillBilling(); await tickBoth();
  await b.waitFor(`!${placeBtn}.disabled`, 30000, "place order enabled (S4)");
  await b.js(`${placeBtn}.click()`);
  await b.waitFor(`location.pathname === '/dev/fake-checkout'`, 30000, "fake page (S4)");
  await pressUntil("Simulate a declined card", `document.body.innerText.includes("The payment didn't go through")`, "payment failed message");
  check(true, "S4 a declined card shows 'The payment didn't go through'");
  await b.clickText("Try again", "button");
  await b.waitFor(`location.pathname === '/checkout'`, 30000, "back to checkout");
  await b.waitFor(`document.body.innerText.includes('Fixture Office Suite') && document.querySelector('#country')`, 30000, "basket back after retry");
  check(true, "S4 'Try again' puts the items back and returns to checkout");

  // ---------- S5: double click Place order -> one order, one payment ----------
  const before = (await sql(`SELECT count(*)::int AS n FROM "Order"`))[0].n;
  await fillBilling(); await tickBoth();
  await b.waitFor(`!${placeBtn}.disabled`, 30000, "place order enabled (S5)");
  await b.js(`(() => { const x = ${placeBtn}; x.click(); x.click(); x.click(); })()`);
  await b.waitFor(`location.pathname === '/dev/fake-checkout'`, 30000, "fake page (S5)");
  await sleep(1000);
  const after = (await sql(`SELECT count(*)::int AS n FROM "Order"`))[0].n;
  const pays = await sql(`SELECT count(*)::int AS n FROM "Payment" WHERE "orderId" = (SELECT id FROM "Order" ORDER BY "createdAt" DESC LIMIT 1)`);
  check(after === before + 1 && pays[0].n === 1, `S5 triple click made exactly one order and one payment (orders +${after - before}, payments ${pays[0].n})`);
  await pressUntil("Cancel and go back", `location.pathname === '/checkout' && document.querySelector('#country')`, "S5 back");

  // ---------- S6: a price moves between quote and Place order ----------
  await b.waitFor(`document.body.innerText.includes('Fixture Office Suite')`, 30000);
  await fillBilling(); await tickBoth();
  await b.waitFor(`!${placeBtn}.disabled`, 30000, "place order enabled (S6)");
  await sql(`UPDATE "VariantPrice" SET "sellingPriceCents" = 5900 WHERE "variantId" = (SELECT id FROM "ProductVariant" WHERE "catalogueProductId" = 'fixture-office-suite')`);
  await b.js(`${placeBtn}.click()`);
  await b.waitFor(`document.body.innerText.includes('A price changed')`, 30000, "price changed message");
  check(true, "S6 a price that moved is reported: 'A price changed since you added it…'");
  check(await b.js(`${placeBtn}.disabled`), "S6 Place order is blocked until the customer accepts the new price");
  await b.clickText("Update my basket to the current prices", "button");
  await b.waitFor(`document.body.innerText.includes('59.00')`, 30000, "updated price shown");
  await b.waitFor(`document.body.innerText.includes('70.80')`, 30000, "new total with tax");
  check(true, "S6 after accepting, the basket shows the new server price (59.00) and the new total with tax (70.80)");
  await sql(`UPDATE "VariantPrice" SET "sellingPriceCents" = 4900 WHERE "variantId" = (SELECT id FROM "ProductVariant" WHERE "catalogueProductId" = 'fixture-office-suite')`);

  // ---------- S7: stock runs out between quote and Place order ----------
  await b.goto(`${BASE}/checkout`);
  await fillBilling();
  await b.waitFor(`document.body.innerText.includes('Update my basket to the current prices')`, 30000, "price notice (S7 setup)");
  await b.clickText("Update my basket to the current prices", "button");
  await tickBoth();
  await b.waitFor(`!${placeBtn}.disabled`, 30000, "place order enabled (S7)");
  const avail = await sql(`SELECT count(*)::int AS n FROM "LicenceInventory" WHERE status = 'available'`);
  await sql(`UPDATE "LicenceInventory" SET status = 'invalid' WHERE status = 'available'`);
  await b.js(`${placeBtn}.click()`);
  await b.waitFor(`document.body.innerText.includes('just sold out')`, 30000, "insufficient stock message");
  check(true, `S7 stock-out is reported specifically ('a product in your basket just sold out') [${avail[0].n} keys were available]`);
  const o7 = await sql(`SELECT count(*)::int AS n FROM "Order" WHERE status = 'pending'`);
  check(o7[0].n === 0, "S7 no half-created order was left behind");
  await sql(`UPDATE "LicenceInventory" SET status = 'available' WHERE status = 'invalid'`);

  console.log(`\n${results.filter((r) => r[0]).length}/${results.length} checks passed`);
} catch (e) {
  console.log("ERROR", e.message);
  console.log("URL:", await b.url().catch(() => "?"));
  console.log("TEXT:", (await b.text().catch(() => "")).slice(0, 800));
  console.log("LOGS:", b.logs.slice(-8).join("\n"));
  await b.screenshot("e2e-fail.png").catch(() => {});
  process.exitCode = 1;
} finally {
  await b.close();
}

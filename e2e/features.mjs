// Manual-only fulfilment (updated 2026-12-13): payment only marks the order paid; the administrator then selects the key and approves (POST /api/fulfilment).
// Browser journeys for discount codes, invoices, support and refund requests, reports, business settings and narrow screens.
// Run AFTER e2e/checkout.mjs on the same throw-away database and dev server (see e2e/README.md). Same rules: every check compares an observed
// value (page, HTTP response, database row) with an expected one and can fail; nothing unverifiable is reported as a pass.
import pg from "pg";
import { launch } from "./cdp.mjs";

const BASE = process.env.E2E_BASE ?? "http://localhost:3217";
const DB = process.env.E2E_DB_URL;
const FIXTURE = { customer: "fixture-customer@example.test", customerPassword: "fixture-customer-dev-password", admin: "fixture-admin@example.test", adminPassword: "fixture-admin-dev-password" };
const SLUG = "fixture-office-suite";
const CODE = "E2ESAVE10";

const results = [];
const check = (cond, msg, detail = "") => {
  results.push({ ok: !!cond, msg });
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}${!cond && detail ? `\n        ${detail}` : ""}`);
  if (!cond) process.exitCode = 1;
  return !!cond;
};
const canon = (v) => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([p], [q]) => (p < q ? -1 : p > q ? 1 : 0))) : x));
const eq = (actual, expected, msg) => check(canon(actual) === canon(expected), msg, `expected ${canon(expected)}\n        actual   ${canon(actual)}`);
const must = (cond, msg, detail) => { if (!check(cond, msg, detail)) throw new Error(`cannot continue: ${msg}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sql = async (text, values) => { const c = new pg.Client({ connectionString: DB }); await c.connect(); try { return (await c.query(text, values)).rows; } finally { await c.end(); } };
const one = async (text, values) => (await sql(text, values))[0];
/** Sets a form control's value the way React notices (input, select or textarea). */
const setValue = (selector, value) => `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('no ${selector.replace(/'/g, "")}'); const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); return true; })()`;

async function main() {
  if (!DB) throw new Error("E2E_DB_URL is not set");
  if (!["localhost", "127.0.0.1"].includes(new URL(BASE).hostname)) throw new Error("E2E_BASE must be local");
  const { db } = await one(`SELECT current_database() AS db`);
  if (!/(throwaway|e2e|test)/i.test(db)) throw new Error(`refusing to run against "${db}": not a throw-away database`);
  must((await one(`SELECT count(*)::int AS n FROM "LicenceInventory" WHERE status = 'available' AND "variantId" = (SELECT id FROM "ProductVariant" WHERE "catalogueProductId" = $1)`, [SLUG])).n >= 1, "F0 at least one synthetic key is still available for the fixture product");

  const a = await launch(9335); // administrator
  const b = await launch(9336); // customer
  try {
    // ---------------- F1 the administrator creates a discount code in the console ----------------
    await a.goto(`${BASE}/admin/login`);
    await a.waitFor(`document.querySelector('#admin-email')`, 60000, "admin sign-in form");
    await a.fill("#admin-email", FIXTURE.admin);
    await a.fill("#admin-password", FIXTURE.adminPassword);
    await a.click("form button[type=submit]");
    await a.waitFor(`location.pathname.startsWith('/admin') && location.pathname !== '/admin/login'`, 60000, "signed in to the console");
    await a.goto(`${BASE}/admin/coupons/new`);
    await a.waitFor(`document.querySelector('input[name=code]') && document.querySelector('input[name=percent]')`, 60000, "coupon form");
    await a.js(setValue("input[name=code]", CODE.toLowerCase()));
    await a.js(setValue("input[name=percent]", "10"));
    await a.js(setValue("input[name=description]", "browser test code"));
    await a.clickText("Create discount code", "button");
    await a.waitFor(`/^\\/admin\\/coupons\\/[^/]+$/.test(location.pathname) && location.pathname !== '/admin/coupons/new'`, 30000, "redirect to the new code");
    const coupon = await one(`SELECT code, kind, "percentBps", active FROM "Coupon" WHERE code = $1`, [CODE]);
    eq(coupon, { code: CODE, kind: "percent", percentBps: 1000, active: true }, "F1 the console created the code, stored in upper case as 10% off and active");
    await a.goto(`${BASE}/admin/coupons`);
    await a.waitFor(`document.body.innerText.includes(${JSON.stringify(CODE)})`, 30000, "code in the list");
    check((await a.text()).includes("10.00% off"), "F1 the discount code list shows the code and '10.00% off'");
    check((await one(`SELECT count(*)::int AS n FROM "AdminAuditLog" WHERE action = 'coupon.create'`)).n === 1, "F1 the creation is in the audit log");

    // ---------------- F2 the customer applies it at checkout and pays the discounted total ----------------
    for (let i = 0; ; i++) {
      await b.goto(`${BASE}/products/${SLUG}`);
      await sleep(3000);
      if ((await b.js(`performance.now()`).catch(() => 0)) > 2500) break;
      if (i >= 6) throw new Error("the dev server never settled");
    }
    await b.goto(`${BASE}/login?next=/products/${SLUG}`);
    await b.waitFor(`document.querySelector('input[type=email]')`);
    await b.fill("input[type=email]", FIXTURE.customer);
    await b.fill("input[type=password]", FIXTURE.customerPassword);
    await b.click("main form button[type=submit]");
    await b.waitFor(`location.pathname === '/products/${SLUG}'`, 30000, "back on the product after sign-in");
    await b.waitFor(`[...document.querySelectorAll('button')].some(x => x.textContent.trim() === 'Add to basket' && !x.disabled)`, 60000, "Add to basket enabled");
    await b.clickText("Add to basket", "button");
    await b.waitFor(`/Basket, [1-9]/.test(document.querySelector('[aria-label^="Basket,"]')?.getAttribute('aria-label') ?? '')`, 20000, "basket has an item");
    await b.goto(`${BASE}/checkout`);
    await b.waitFor(`document.querySelector('#country')?.options.length > 1`, 30000, "billing form");
    const qty = await b.js(`Number((document.body.innerText.match(/(\\d+) × €49\\.00/) || [])[1] || 0)`);
    must(qty >= 1, "F2 the basket holds the fixture product", String(qty));
    await b.fill("input[name=name]", "Fixture Customer");
    await b.fill("input[name=line1]", "1 Fixture Street");
    await b.fill("input[name=city]", "Fixtureville");
    await b.fill("#country", "XX");
    await b.fill("input[name=phone]", "+971 50 123 4567");
    await b.waitFor(`document.body.innerText.includes('Place order and pay €')`, 30000, "tax quote");
    await b.js(setValue("#coupon", "nope-code"));
    await b.clickText("Apply", "button");
    await b.waitFor(`document.querySelector('#coupon-error')`, 20000, "refusal shown");
    eq(await b.js(`document.querySelector('#coupon-error').textContent`), "That discount code is not valid.", "F2 an unknown code is refused with a plain sentence");
    await b.js(setValue("#coupon", CODE.toLowerCase()));
    await b.clickText("Apply", "button");
    await b.waitFor(`document.body.innerText.includes(${JSON.stringify(`${CODE} applied`)})`, 20000, "code applied");
    const net = 4900 * qty, disc = Math.floor(net * 0.1), tax = Math.round((net - disc) * 0.2), total = net - disc + tax;
    const fmt = (c) => `€${(c / 100).toFixed(2)}`;
    const dl = await b.js(`Object.fromEntries([...document.querySelectorAll('dt')].map(dt => [dt.textContent.trim(), dt.nextElementSibling?.textContent.trim() ?? null]))`);
    eq({ discount: dl[`Discount(${CODE})`], total: dl.Total }, { discount: `−${fmt(disc)}`, total: fmt(total) }, `F2 the summary shows the discount and the discounted total (${fmt(total)})`);
    await b.js(`[...document.querySelectorAll('input[type=checkbox]')].forEach(c => { if (!c.checked) c.click(); })`);
    const placeBtn = `[...document.querySelectorAll('button[type=submit]')].find(x => x.textContent.includes('Place order'))`;
    await b.waitFor(`!${placeBtn}.disabled`, 10000, "place order enabled");
    check((await b.js(`${placeBtn}.textContent`)).includes(fmt(total)), "F2 the Place order button names the discounted total");
    await b.js(`${placeBtn}.click()`);
    await b.waitFor(`location.pathname === '/dev/fake-checkout'`, 30000, "payment page");
    const order = await one(`SELECT id, "orderNumber", "discountCents", "totalCents", "couponCode" FROM "Order" ORDER BY "createdAt" DESC LIMIT 1`);
    eq({ d: order.discountCents, t: order.totalCents, c: order.couponCode }, { d: disc, t: total, c: CODE }, "F2 the order is stored with the discount, the discounted total and the code");
    eq((await one(`SELECT "amountCents" FROM "Payment" WHERE "orderId" = $1`, [order.id])).amountCents, total, "F2 the payment is for the discounted total");
    for (let i = 0; i < 8; i++) {
      await b.clickText("Pay successfully", "button").catch(() => {});
      try { await b.waitFor(`location.pathname === '/checkout/return'`, 4000); break; } catch { /* not hydrated yet */ }
    }
    await b.waitFor(`document.body.innerText.includes('Payment received')`, 60000, "payment received (awaiting team review) on the return page");
    const awaiting = await one(`SELECT o."paymentStatus", o."fulfilmentStatus", (SELECT count(*)::int FROM "LicenceAssignment" la JOIN "OrderItem" oi ON oi.id = la."orderItemId" WHERE oi."orderId" = o.id) AS assigned FROM "Order" o WHERE o.id = $1`, [order.id]);
    eq(awaiting, { paymentStatus: "paid", fulfilmentStatus: "unfulfilled", assigned: 0 }, "F2 payment alone assigns nothing: the order is paid and awaiting team review");
    // STAFF step: the administrator selects the key held for the line and approves (the endpoint the console's "Select keys and approve" uses).
    const line = await one(`SELECT oi.id AS item, (SELECT array_agg(i.id ORDER BY i.id) FROM "LicenceInventory" i WHERE i."reservedForOrderItemId" = oi.id AND i.status = 'reserved') AS keys, oi.quantity AS qty FROM "OrderItem" oi WHERE oi."orderId" = $1`, [order.id]);
    must((line.keys ?? []).length === line.qty, "F2 one key is held per unit of the paid order's line", JSON.stringify(line));
    const approve = await a.js(`fetch('/api/fulfilment', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ orderId: ${JSON.stringify(order.id)}, keys: { ${JSON.stringify(line.item)}: ${JSON.stringify(line.keys)} } }) }).then(async r => ({ status: r.status, error: (await r.json().catch(() => ({}))).error }))`);
    if (approve.status !== 200) console.log('        approval refused:', JSON.stringify(approve));
    eq(approve.status, 200, "F2 the administrator's key selection and approval is accepted");
    const paid = await one(`SELECT o."paymentStatus", o."fulfilmentStatus", (SELECT count(*)::int FROM "CouponRedemption" r WHERE r."orderId" = o.id) AS redemptions, (SELECT number FROM "Invoice" i WHERE i."orderId" = o.id) AS invoice FROM "Order" o WHERE o.id = $1`, [order.id]);
    eq({ p: paid.paymentStatus, f: paid.fulfilmentStatus, r: paid.redemptions, inv: /^INV-\d{4}-\d{6}$/.test(paid.invoice ?? "") }, { p: "paid", f: "fulfilled", r: 1, inv: true }, "F2 paid and fulfilled, one redemption recorded, invoice numbered");

    // ---------------- F3 the invoice ----------------
    await b.goto(`${BASE}/account/orders`);
    await b.waitFor(`[...document.querySelectorAll('a')].some(x => x.textContent.trim() === 'Invoice' && x.getAttribute('href').includes(${JSON.stringify(order.id)}))`, 30000, "invoice link");
    const pdf = await b.js(`fetch('/api/orders/${order.id}/invoice').then(async r => ({ status: r.status, type: r.headers.get('content-type'), head: new TextDecoder().decode((await r.arrayBuffer()).slice(0, 5)), name: (r.headers.get('content-disposition') || '').replace(/^.*filename="|"$/g, '') }))`);
    eq(pdf, { status: 200, type: "application/pdf", head: "%PDF-", name: `invoice-${paid.invoice}.pdf` }, "F3 the customer downloads their invoice as a PDF named after its number");
    const other = await b.js(`fetch('/api/orders/does-not-exist-000/invoice').then(r => r.status)`);
    eq(other, 404, "F3 an order that is not theirs answers 404");

    // ---------------- F4 refund request ----------------
    await b.goto(`${BASE}/account/support/new?order=${order.id}&refund=1`);
    await b.waitFor(`document.body.innerText.includes('I would like a refund for this order') && document.querySelector('#reason')`, 30000, "refund form");
    await b.js(setValue("#subject", `Refund for ${order.orderNumber}`));
    await b.js(setValue("#message", "The key says it is for a different edition. Please refund."));
    await b.js(setValue("#reason", "wrong_product"));
    await b.clickText("Send refund request", "button");
    await b.waitFor(`location.pathname === '/account/support/ticket'`, 30000, "ticket page");
    await b.waitFor(`document.body.innerText.includes('Refund request under review')`, 30000, "refund state shown");
    const ticket = await one(`SELECT t.id, t.number, t.category, t.status, r.status AS rr, r.reason FROM "SupportTicket" t JOIN "RefundRequest" r ON r."ticketId" = t.id WHERE t."orderId" = $1`, [order.id]);
    eq({ c: ticket.category, s: ticket.status, rr: ticket.rr, reason: ticket.reason }, { c: "refund", s: "open", rr: "pending", reason: "wrong_product" }, "F4 the request is stored as an open refund ticket with a pending refund request");
    check((await b.text()).includes(ticket.number), "F4 the customer sees the ticket number");

    // ---------------- F5 the administrator declines it ----------------
    await a.goto(`${BASE}/admin/support?refund=pending`);
    await a.waitFor(`document.querySelector('table')`, 30000, "support queue table");
    const row = await a.js(`[...document.querySelectorAll('tbody tr')].map(tr => tr.innerText).find(t => t.includes(${JSON.stringify(ticket.number)})) ?? null`);
    check(row !== null && row.includes("Refund pending") && row.includes(order.orderNumber), "F5 the support queue (filtered to pending refunds) lists the ticket with its order and 'Refund pending'", String(row));
    await a.goto(`${BASE}/admin/support/${ticket.id}`);
    await a.waitFor(`document.querySelector('textarea[name=note]')`, 30000, "decision form");
    await a.js(`(() => { const s = [...document.querySelectorAll('select')].find(x => [...x.options].some(o => o.value === 'decline')); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'decline'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await a.waitFor(`[...document.querySelectorAll('button')].some(x => x.textContent.trim() === 'Decline request')`, 10000, "decline button");
    await a.js(setValue("textarea[name=note]", "The key was activated, so under the terms it cannot be refunded. We can help with activation instead."));
    await a.clickText("Decline request", "button");
    await a.waitFor(`document.body.innerText.includes('Decision note') && !document.querySelector('textarea[name=note]')`, 30000, "the refund panel shows the decision");
    const after = await one(`SELECT r.status, (SELECT count(*)::int FROM "EmailOutbox" e WHERE e.template = 'refund_request_decided') AS mails, (SELECT count(*)::int FROM "Refund") AS refunds FROM "RefundRequest" r WHERE r."ticketId" = $1`, [ticket.id]);
    eq(after, { status: "declined", mails: 1, refunds: 0 }, "F5 declined: the customer is emailed and no refund is made");
    await b.goto(`${BASE}/account/support/ticket?id=${ticket.id}`);
    await b.waitFor(`document.body.innerText.includes('Refund declined')`, 30000, "customer sees the decision");
    check((await b.text()).includes("The key was activated"), "F5 the customer reads the administrator's note");

    // ---------------- F6 reports, F7 settings ----------------
    const gross = (await one(`SELECT coalesce(sum("totalCents"),0)::int AS g FROM "Order" WHERE id IN (SELECT "orderId" FROM "OrderStatusEvent" WHERE "toStatus" = 'paid')`)).g;
    await a.goto(`${BASE}/admin/reports`);
    await a.waitFor(`document.body.innerText.includes('Gross sales')`, 60000, "report");
    const shown = await a.js(`[...document.querySelectorAll('dt')].find(d => d.textContent.trim() === 'Gross sales')?.nextElementSibling?.textContent.trim()`);
    eq(shown, new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR" }).format((gross / 100).toFixed(2)), "F6 the report's gross sales equals the sum of paid orders in the database");
    const csv = await a.js(`fetch(document.querySelector('a[href*="/api/admin/reports/sales/csv"]').getAttribute('href')).then(async r => ({ status: r.status, lines: (await r.text()).trim().split('\\r\\n').length }))`);
    const paidOrders = (await one(`SELECT count(DISTINCT "orderId")::int AS n FROM "OrderStatusEvent" WHERE "toStatus" = 'paid'`)).n;
    eq(csv, { status: 200, lines: paidOrders + 1 }, "F6 the CSV export has a header and one row per paid order");
    await a.goto(`${BASE}/admin/settings`);
    await a.waitFor(`document.querySelector('input[name=legalName]')`, 30000, "settings form");
    check((await a.text()).includes("Invoices are missing seller details"), "F7 the settings page warns that seller details are missing");
    await a.js(setValue("input[name=legalName]", "Example Test Trading Ltd"));
    await a.js(setValue("input[name=expiryWarningDays]", "45"));
    await a.clickText("Save settings", "button");
    await a.waitFor(`document.body.innerText.includes('Settings saved.')`, 30000, "saved");
    eq((await one(`SELECT "legalName" FROM "BusinessSettings" WHERE id = 'default'`)).legalName, "Example Test Trading Ltd", "F7 the business settings were saved");
    eq((await one(`SELECT "expiryWarningDays" AS d FROM "BusinessSettings" WHERE id = 'default'`)).d, 45, "F7 the expiring-stock warning period (days) is configurable and was saved");

    // ---------------- F9 an expired key that was never shown cannot be shown: warning, support instructions, no key ----------------
    // (the supplier's term is recorded as ended for the key of the F2 order, which the customer has not revealed)
    const sold = await one(`SELECT l.id AS "inventoryId", a.id AS "assignmentId", l.status FROM "LicenceAssignment" a JOIN "LicenceInventory" l ON l.id = a."inventoryId" JOIN "OrderItem" i ON i.id = a."orderItemId" WHERE i."orderId" = $1`, [order.id]);
    eq(sold.status, "assigned", "F9 the F2 order's key has not been shown to the customer");
    await sql(`UPDATE "LicenceInventory" SET "expiresAt" = (now() AT TIME ZONE 'UTC') - interval '1 hour', "expiryRef" = 'E2E-SUPPLIER-REF' WHERE id = $1`, [sold.inventoryId]);
    await b.goto(`${BASE}/account/orders`);
    // licence lines load on request: open the F2 order's card first
    await b.waitFor(`[...document.querySelectorAll('li')].some(li => li.querySelector('h3')?.textContent.includes(${JSON.stringify(order.orderNumber)}))`, 30000, "the F2 order's card");
    await b.js(`[...[...document.querySelectorAll('li')].find(li => li.querySelector('h3')?.textContent.includes(${JSON.stringify(order.orderNumber)})).querySelectorAll('button')].find(x => x.textContent.trim() === 'View licences').click()`);
    await b.waitFor(`document.body.innerText.includes('has expired and cannot be shown')`, 60000, "the expiry warning");
    const card = await b.js(`(() => { const al = [...document.querySelectorAll('[role=alert]')].find((e) => e.textContent.includes('has expired and cannot be shown')); const li = al.closest('li'); const names = [...li.querySelectorAll('button')].map((x) => x.textContent.trim()); return { instructions: /replacement or a refund/.test(al.textContent), showButton: names.includes('Show licence key'), supportButton: names.includes('Contact support about this expired key') }; })()`);
    eq(card, { instructions: true, showButton: false, supportButton: true }, "F9 the customer sees the expiry warning with support instructions, no Show-key button, and a way to contact support");
    const blocked = await b.js(`fetch('/api/orders/${order.id}/licences/${sold.assignmentId}/reveal', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).then(async (r) => ({ status: r.status, text: await r.text() }))`);
    eq({ status: blocked.status, code: JSON.parse(blocked.text).error?.code, leaksKey: blocked.text.includes('licenceKey') }, { status: 409, code: "licence_expired", leaksKey: false }, "F9 revealing it is refused (409) and no key is returned");
    check((await one(`SELECT count(*)::int AS n FROM "LicenceAccessLog" WHERE "assignmentId" = $1 AND action = 'reveal_blocked_expired'`, [sold.assignmentId])).n >= 1, "F9 the blocked attempt is recorded");
    await b.clickText("Contact support about this expired key", "button");
    await b.waitFor(`document.querySelector('textarea')`, 10000, "the support form");
    await b.clickText("Send report", "button");
    await b.waitFor(`document.body.innerText.includes('Problem reported (')`, 30000, "report sent");
    eq((await one(`SELECT t.category, r.status FROM "LicenceReport" r JOIN "SupportTicket" t ON t.id = r."ticketId" WHERE r."assignmentId" = $1`, [sold.assignmentId])), { category: "licence_key", status: "open" }, "F9 the customer's request reached support as an open licence-key report");

    // ---------------- F8 narrow screens: no sideways scrolling ----------------
    await b.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    for (const path of ["/", `/products/${SLUG}`, "/products", "/checkout", "/account/orders", "/account/support", `/account/support/ticket?id=${ticket.id}`]) {
      await b.goto(`${BASE}${path}`);
      await sleep(1500);
      const w = await b.js(`({ doc: document.documentElement.scrollWidth, view: window.innerWidth })`);
      check(w.doc <= w.view + 1, `F8 ${path} fits a 390px phone screen without sideways scrolling`, JSON.stringify(w));
    }
  } catch (e) {
    check(false, `run aborted: ${e.message}`);
    try { console.log((await b.text()).slice(0, 600)); } catch { /* ignore */ }
  } finally {
    await a.close();
    await b.close();
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed, ${failed} failed`);
  // E2E_MIN_CHECKS (CI sets 29): fewer checks than expected means a scenario silently did not run, which must fail, not pass.
  const MIN_CHECKS = Number(process.env.E2E_MIN_CHECKS ?? 0);
  if (results.length < MIN_CHECKS) {
    console.log(`FAIL  only ${results.length} checks ran; at least ${MIN_CHECKS} are expected`);
    process.exitCode = 1;
  }
}

main().catch((e) => { console.error(e); process.exit(1); });

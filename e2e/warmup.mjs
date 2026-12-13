// Warm-up for the browser suites (npm run e2e:warmup). Run it once after the dev server starts and BEFORE e2e:checkout / e2e:features / e2e:a11y.
// Why: `next dev --webpack` compiles a route the first time it is requested and then hot-reloads connected pages; a reload that lands in the
// middle of a test step (an in-flight fetch, a form just submitted) fails that step although the application is fine. Visiting every route the
// suites use first makes those compiles happen here, where nothing is being asserted. It signs in as the fixture customer and administrator
// (the same accounts the suites use), creates no orders, tickets or other data, and asserts nothing.
import { launch } from "./cdp.mjs";
const BASE = process.env.E2E_BASE ?? "http://localhost:3217";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// API routes the suites call, requested once without credentials (they answer 401/404/405: the point is only that the route gets compiled).
// Deliberately NOT every route: compiling all of them in one dev server exhausted its memory ("approaching the used memory threshold, restarting").
for (const url of ["/api/admin/payments/x/refunds", "/api/admin/audit", "/api/admin/admin-users", "/api/admin/products/x/images", "/api/admin/licences/x/expiry", "/api/admin/products", "/api/admin/navigation", "/api/admin/licences/import", "/api/admin/reports/sales/csv", "/media/x", "/api/admin/dashboard", "/api/admin/auth/logout"]) await fetch(BASE + url).then((r) => r.arrayBuffer()).catch(() => {});
const b = await launch(9341);
const a = await launch(9342);
try {
  await b.goto(`${BASE}/login?next=/account`);
  await b.waitFor(`document.querySelector('input[type=email]')`, 60000, "sign-in form");
  await b.fill("input[type=email]", "fixture-customer@example.test");
  await b.fill("input[type=password]", "fixture-customer-dev-password");
  await b.click("main form button[type=submit]");
  await b.waitFor(`location.pathname.startsWith('/account')`, 60000, "customer signed in");
  for (const p of ["/account", "/account/orders", "/account/addresses", "/account/support", "/account/support/new?refund=1", "/account/support/ticket?id=x", "/checkout", "/checkout/return?order=x", "/wishlist", "/compare", "/products/fixture-office-suite"]) { await b.goto(`${BASE}${p}`); await sleep(2500); }
  await a.goto(`${BASE}/admin/login`);
  await a.waitFor(`document.querySelector('#admin-email')`, 60000, "admin sign-in form");
  await a.fill("#admin-email", "fixture-admin@example.test");
  await a.fill("#admin-password", "fixture-admin-dev-password");
  await a.click("form button[type=submit]");
  await a.waitFor(`location.pathname.startsWith('/admin') && location.pathname !== '/admin/login'`, 60000, "admin signed in");
  for (const p of ["/admin", "/admin/orders", "/admin/orders/x", "/admin/licences", "/admin/licences/x", "/admin/licences/assignments", "/admin/support", "/admin/support/x", "/admin/coupons", "/admin/coupons/new", "/admin/reports", "/admin/settings", "/admin/customers", "/admin/products", "/admin/audit", "/admin/navigation", "/admin/products/new", "/admin/products/x", "/admin/publishers", "/admin/publishers/new", "/admin/publishers/x", "/admin/categories", "/admin/categories/new", "/admin/categories/x", "/admin/licences/import", "/admin/customers/x", "/admin/jobs", "/admin/exceptions", "/admin/configuration"]) { await a.goto(`${BASE}${p}`); await sleep(2500); }
  for (const p of ["/api/admin/licences/x", "/api/admin/orders/x", "/api/admin/licence-assignments", "/api/admin/licences", "/api/admin/orders", "/api/admin/support", "/api/admin/products/x/images", "/api/admin/licences/x/expiry", "/api/admin/navigation", "/api/admin/licences/import", "/api/admin/products", "/api/admin/reports/sales/csv", "/media/x", "/api/orders/x/licences/y/reveal", "/api/orders/x/licences/y/report", "/api/orders/x/invoice"]) { await a.js(`fetch(${JSON.stringify(p)}).then(r => r.status)`); await sleep(800); }
  console.log("warm-up done");
} finally { await a.close(); await b.close(); }

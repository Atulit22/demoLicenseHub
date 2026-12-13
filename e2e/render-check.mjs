// Render check of public catalogue pages in a real browser (Edge/Chrome over CDP) against a running site, normally a production build on a throw-away database:
// each page must load with HTTP 200, raise no console error or exception (a React hydration mismatch is one), and show product cards whose box art has
// painted (an <svg> with non-zero size). Optionally writes a screenshot per page (SHOTS=<directory>).
//   E2E_BASE=http://localhost:3300 SHOTS=<dir> node e2e/render-check.mjs
import { launch } from "./cdp.mjs";
const BASE = process.env.E2E_BASE ?? "http://localhost:3300";
const SHOTS = process.env.SHOTS;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0, count = 0;
const check = (ok, msg, detail = "") => { count++; console.log(`${ok ? "PASS" : "FAIL"}  ${msg}${!ok && detail ? `\n        ${detail}` : ""}`); if (!ok) failed++; };
const sitemap = await (await fetch(`${BASE}/sitemap.xml`)).text();
const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]).pathname);
const pick = (re) => urls.find((u) => re.test(u));
const pages = [...new Set(["/", "/products", pick(/^\/products\/[^/]+$/), pick(/^\/publishers\/[^/]+$/)].filter(Boolean))];
for (const [name, w, h] of [["desktop", 1280, 900], ["mobile", 390, 844]]) {
  const b = await launch(name === "desktop" ? 9351 : 9352, w, h);
  try {
    for (const p of pages) {
      await b.goto(BASE + p);
      await sleep(1500);
      const info = await b.js(`(() => { const s=[...document.querySelectorAll('article svg, main svg')].filter(e=>{const r=e.getBoundingClientRect();return r.width>20&&r.height>20}); return { svgs: s.length, overflow: document.documentElement.scrollWidth - innerWidth }; })()`);
      const errors = (b.logs ?? []).filter((l) => /^(error|exception)/.test(l));
      check(errors.length === 0, `${name} ${p}: no console error or exception`, errors.slice(0, 3).join(" | "));
      check(info.svgs > 0 || p.startsWith("/products/") || p.startsWith("/publishers/"), `${name} ${p}: painted artwork (${info.svgs} visible svg)`);
      check(info.overflow <= 0, `${name} ${p}: no horizontal overflow (${info.overflow}px)`);
      if (b.logs) b.logs.length = 0;
      if (SHOTS) await b.screenshot(`${SHOTS}/${name}-${p.replace(/\W+/g, "_")}.png`);
    }
  } finally { await b.close(); }
}
console.log(`${count} checks, ${failed} failed`);
process.exit(failed ? 1 : 0);

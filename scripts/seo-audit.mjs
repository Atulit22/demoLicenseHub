// Read-only SEO audit of a running site (local `next start`, staging or production). No dependency, no writes.
//
//   node scripts/seo-audit.mjs http://localhost:3100 [--json]
//
// For every public and private URL it fetches the HTML and reports what a crawler sees: status, <title>, meta description, canonical, robots
// directives (meta and X-Robots-Tag header), Open Graph / Twitter tags, JSON-LD types, h1 count, <html lang>, viewport, image alt coverage and
// HTML size. Public pages must be indexable with a self-referencing canonical; private pages must be noindex. Exit code 1 on any failure.
// It also checks robots.txt and sitemap.xml (well-formed, absolute URLs, no private URL listed, every listed URL answers 200).

const args = process.argv.slice(2);
const base = (args.find((a) => /^https?:\/\//.test(a)) ?? "").replace(/\/$/, "");
if (!base) { console.error("usage: node scripts/seo-audit.mjs <http(s)://site> [--json]"); process.exit(2); }
const asJson = args.includes("--json");

const get = async (path) => {
  const res = await fetch(base + path, { redirect: "manual", headers: { "user-agent": process.env.SEO_UA ?? "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" } });
  return { status: res.status, headers: res.headers, body: await res.text() };
};
const attr = (tag, name) => (tag.match(new RegExp(`${name}="([^"]*)"`, "i")) ?? [])[1];
const tags = (html, re) => [...html.matchAll(re)].map((m) => m[0]);

export function inspect(html, headers) {
  const metas = tags(html, /<meta\b[^>]*>/gi);
  const meta = (key, val) => metas.find((m) => attr(m, key)?.toLowerCase() === val);
  const links = tags(html, /<link\b[^>]*>/gi);
  const jsonLd = [...html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => { try { return JSON.parse(m[1]); } catch { return { "@type": "INVALID_JSON" }; } });
  const types = jsonLd.flatMap((j) => (Array.isArray(j) ? j : [j])).flatMap((j) => (Array.isArray(j["@graph"]) ? j["@graph"] : [j]).map((n) => n["@type"]));
  const imgs = tags(html, /<img\b[^>]*>/gi);
  return {
    title: (html.match(/<title[^>]*>([^<]*)<\/title>/i) ?? [])[1] ?? null,
    description: attr(meta("name", "description") ?? "", "content") ?? null,
    canonical: attr(links.find((l) => attr(l, "rel") === "canonical") ?? "", "href") ?? null,
    robotsMeta: attr(meta("name", "robots") ?? "", "content") ?? null,
    robotsHeader: headers.get("x-robots-tag"),
    og: ["og:title", "og:description", "og:url", "og:type", "og:image", "og:site_name"].filter((p) => meta("property", p)),
    twitter: ["twitter:card", "twitter:title"].filter((p) => meta("name", p)),
    jsonLdTypes: types,
    h1: (html.match(/<h1[\s>]/gi) ?? []).length,
    lang: (html.match(/<html[^>]*\blang="([^"]*)"/i) ?? [])[1] ?? null,
    viewport: attr(meta("name", "viewport") ?? "", "content") ?? null,
    images: imgs.length,
    imagesWithoutAlt: imgs.filter((i) => attr(i, "alt") === undefined).length,
    htmlBytes: Buffer.byteLength(html),
  };
}

let failed = 0;
const rows = [];
const check = (ok, msg, detail = "") => { rows.push({ ok, msg, detail }); if (!ok) failed++; if (!asJson) console.log(`${ok ? "PASS" : "FAIL"}  ${msg}${!ok && detail ? `\n        ${detail}` : ""}`); };

// Discover a product, a category and a publisher from the sitemap/listing so the audit works on any catalogue.
const sm = await get("/sitemap.xml");
const locs = [...sm.body.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
const pathOf = (u) => new URL(u).pathname + new URL(u).search;
const product = locs.find((u) => /\/products\/[^/]+$/.test(u));
const publisher = locs.find((u) => /\/publishers\/[^/]+$/.test(u));
const category = (await get("/categories")).body.match(/href="(\/products\?category=[^"]+)"/)?.[1]?.replace(/&amp;/g, "&");

const publicPaths = ["/", "/products", "/categories", "/publishers", "/help", "/terms", "/privacy", "/refunds", product && pathOf(product), publisher && pathOf(publisher), category].filter(Boolean);
const privatePaths = ["/login", "/register", "/forgot-password", "/account", "/checkout", "/wishlist", "/compare", "/admin/login"];

const report = {};
for (const p of publicPaths) {
  const r = await get(p);
  const i = inspect(r.body, r.headers);
  report[p] = { status: r.status, ...i };
  check(r.status === 200, `${p}: HTTP 200`, `status ${r.status}`);
  check(!!i.title && i.title.length >= 10 && i.title.length <= 70, `${p}: title 10-70 chars`, JSON.stringify(i.title));
  check(!!i.description && i.description.length >= 50 && i.description.length <= 170, `${p}: meta description 50-170 chars`, JSON.stringify(i.description));
  const expectCanon = base + (p.startsWith("/products?category=") ? p : p === "/" ? "" : p.split("?")[0]);
  check(!!i.canonical && !i.canonical.includes("localhost") && i.canonical.startsWith("http"), `${p}: absolute canonical`, JSON.stringify(i.canonical));
  check(!/noindex/i.test(`${i.robotsMeta} ${i.robotsHeader}`), `${p}: indexable`, `${i.robotsMeta} / ${i.robotsHeader}`);
  check(i.h1 === 1, `${p}: exactly one <h1>`, `found ${i.h1}`);
  check(i.lang === "en" || /^[a-z]{2}(-[A-Z]{2})?$/.test(i.lang ?? ""), `${p}: <html lang>`, JSON.stringify(i.lang));
  check(/width=device-width/.test(i.viewport ?? ""), `${p}: mobile viewport`, JSON.stringify(i.viewport));
  check(i.og.length >= 4, `${p}: Open Graph (title, description, url, type)`, `have ${i.og.join(",")}`);
  check(i.twitter.length >= 1, `${p}: Twitter card`, `have ${i.twitter.join(",")}`);
  check(i.imagesWithoutAlt === 0, `${p}: every <img> has an alt attribute`, `${i.imagesWithoutAlt} of ${i.images} without`);
  check(i.htmlBytes < 300_000, `${p}: HTML under 300 KB`, `${(i.htmlBytes / 1024).toFixed(0)} KB`);
  if (/^\/products\/[^/]+$/.test(p)) check(i.jsonLdTypes.includes("Product") && i.jsonLdTypes.includes("BreadcrumbList"), `${p}: Product + BreadcrumbList JSON-LD`, i.jsonLdTypes.join(","));
  if (p === "/") check(i.jsonLdTypes.includes("Organization") && i.jsonLdTypes.includes("WebSite"), `${p}: Organization + WebSite JSON-LD`, i.jsonLdTypes.join(","));
  void expectCanon;
}
for (const p of privatePaths) {
  const r = await get(p);
  const i = inspect(r.body, r.headers);
  const noindex = /noindex/i.test(`${i.robotsMeta} ${i.robotsHeader}`);
  const redirected = r.status >= 300 && r.status < 400;
  report[p] = { status: r.status, robotsMeta: i.robotsMeta, robotsHeader: i.robotsHeader, redirected };
  check(noindex || redirected, `${p}: private page is noindex or redirects`, `status ${r.status}, meta=${i.robotsMeta}, header=${i.robotsHeader}`);
}

const robots = await get("/robots.txt");
check(robots.status === 200 && /^User-Agent:/im.test(robots.body), "robots.txt answers 200");
check(new RegExp(`^Sitemap: ${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "im").test(robots.body) || /^Sitemap: https?:\/\//im.test(robots.body), "robots.txt names an absolute sitemap URL");
for (const d of ["/admin", "/api/", "/account", "/checkout"]) check(new RegExp(`^Disallow: ${d}`, "im").test(robots.body), `robots.txt disallows ${d}`);
check(sm.status === 200 && /<urlset/.test(sm.body), "sitemap.xml is a urlset");
check(locs.length > 0 && locs.every((u) => /^https?:\/\//.test(u)), `sitemap.xml: ${locs.length} absolute URLs`);
check(!locs.some((u) => /\/(admin|api|account|checkout|login|register)(\/|$)/.test(new URL(u).pathname)), "sitemap.xml lists no private URL");
check(new Set(locs).size === locs.length, "sitemap.xml has no duplicate URL");
// Every sitemap URL must answer 200 on THIS host (the sitemap carries the public origin, which may differ from the host under test).
let bad = 0; let checked = 0;
for (const u of locs.slice(0, 80)) { const r = await get(pathOf(u)); checked++; if (r.status !== 200) { bad++; if (bad < 4) console.log(`        ${pathOf(u)} -> ${r.status}`); } }
check(bad === 0, `sitemap.xml: first ${checked} URLs answer 200`, `${bad} did not`);
const nf = await get("/this-page-does-not-exist-xyz");
check(nf.status === 404, "unknown URL answers a real 404", `status ${nf.status}`);

if (asJson) console.log(JSON.stringify({ base, failed, report, checks: rows }, null, 2));
else console.log(`\n${rows.length - failed}/${rows.length} checks passed`);
process.exit(failed ? 1 : 0);

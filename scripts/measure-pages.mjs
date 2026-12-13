// Page-weight measurement of a running site (local `next start`): for each page, the HTML as served (raw and gzip), how much of it is the RSC flight
// payload (`self.__next_f.push`), how many <svg> elements it carries, and the JavaScript the page references (raw and gzip, each file counted once).
//
//   node scripts/measure-pages.mjs http://localhost:3300 [--json] [/extra/path ...]
//
// Read-only. Sizes are bytes of what the server sent for one GET with no cookies; they say nothing about rendering time or real-network behaviour.
import { gzipSync } from "node:zlib";

const args = process.argv.slice(2);
const base = (args.find((a) => /^https?:\/\//.test(a)) ?? "").replace(/\/$/, "");
if (!base) { console.error("usage: node scripts/measure-pages.mjs <http://localhost:port> [--json] [/path ...]"); process.exit(2); }
const asJson = args.includes("--json");
const extra = args.filter((a) => a.startsWith("/"));

const get = async (path) => { const r = await fetch(base + path, { redirect: "manual" }); return { status: r.status, buf: Buffer.from(await r.arrayBuffer()) }; };
const sitemap = (await get("/sitemap.xml")).buf.toString("utf8");
const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]).pathname);
const first = (re) => urls.find((u) => re.test(u));
const paths = [...new Set(["/", "/products", first(/^\/products\/[^/]+$/), first(/^\/publishers\/[^/]+$/), first(/^\/categories\/[^/]+$/), ...extra].filter(Boolean))];

const jsSeen = new Map();
const rows = [];
for (const path of paths) {
  const { status, buf } = await get(path);
  const html = buf.toString("utf8");
  const flight = [...html.matchAll(/<script>self\.__next_f\.push\(([\s\S]*?)\)<\/script>/g)].reduce((n, m) => n + Buffer.byteLength(m[0]), 0);
  const scripts = [...new Set([...html.matchAll(/<script[^>]*\ssrc="([^"]+\.js[^"]*)"/g)].map((m) => m[1]))];
  for (const s of scripts) if (!jsSeen.has(s)) jsSeen.set(s, (await get(s)).buf);
  const js = scripts.map((s) => jsSeen.get(s));
  rows.push({
    path, status, htmlRaw: buf.length, htmlGzip: gzipSync(buf).length, flightRaw: flight, svgs: (html.match(/<svg\b/g) ?? []).length,
    jsFiles: scripts.length, jsRaw: js.reduce((n, b) => n + b.length, 0), jsGzip: js.reduce((n, b) => n + gzipSync(b).length, 0),
  });
}
if (asJson) console.log(JSON.stringify(rows, null, 1));
else {
  console.log("path".padEnd(34) + ["status", "htmlRaw", "htmlGz", "flight", "svgs", "jsFiles", "jsRaw", "jsGz"].map((h) => h.padStart(9)).join(""));
  for (const r of rows) console.log(r.path.padEnd(34) + [r.status, r.htmlRaw, r.htmlGzip, r.flightRaw, r.svgs, r.jsFiles, r.jsRaw, r.jsGzip].map((v) => String(v).padStart(9)).join(""));
}

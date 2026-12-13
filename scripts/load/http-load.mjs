// HTTP load generator for a running Tresbizz site (local `next start`, staging). No dependency, read-only: it only issues GET requests.
//
//   node scripts/load/http-load.mjs http://localhost:3100 --vus 50,100,250,500,1000 --duration 30 --ramp 5 --think 0 [--pid <server pid>] [--out file.json]
//
// A closed-loop model: each virtual user (VU) sends one request, waits for the whole response body, waits `--think` ms (a random 50%-150% of it), and repeats.
// `--think 0` is a stress profile (the offered load is whatever the server can answer); `--think 2000` approximates people reading a page between clicks.
// Requests per second are therefore RESULTS, never inputs. Each level starts from a ramp (VUs start spread over `--ramp` seconds) that is excluded from the
// figures; only the steady window is counted. Latency is time to the last body byte. Errors = network failure, timeout (10 s) or HTTP >= 500; 429 is counted
// apart because it is the rate limiter working, not a failure. Anything else unexpected (e.g. 404 on a page the sitemap lists) is a "bad status" error.
//
// What it does NOT do: fetch static assets (JS/CSS/images/fonts: a CDN serves them in production), run a browser, or exercise checkout/payment
// (the fake payment provider is refused by a production build; the purchase path is covered by src/server/load/k2.load.ts, in process).
// The generator and the server share one machine in a local run: read the numbers as a lower bound for the machine, not for production hosting.

import http from "node:http";
import https from "node:https";
import { execFile } from "node:child_process";
import { writeFileSync } from "node:fs";
import os from "node:os";

const args = process.argv.slice(2);
const base = (args.find((a) => /^https?:\/\//.test(a)) ?? "").replace(/\/$/, "");
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
if (!base) { console.error("usage: node scripts/load/http-load.mjs <http(s)://site> [--vus 50,100] [--duration 30] [--ramp 5] [--think 0] [--pid N] [--out file.json]"); process.exit(2); }
const levels = opt("vus", "50,100,250,500,1000").split(",").map(Number);
const durationS = Number(opt("duration", 30));
const rampS = Number(opt("ramp", 5));
const thinkMs = Number(opt("think", 0));
const serverPid = opt("pid");
const outFile = opt("out");
const TIMEOUT_MS = 10_000;

const url = new URL(base);
const lib = url.protocol === "https:" ? https : http;
const agent = new lib.Agent({ keepAlive: true, maxSockets: Infinity, maxFreeSockets: 2000 });

function request(path, headers) {
  return new Promise((resolve) => {
    const t0 = process.hrtime.bigint();
    let done = false;
    const finish = (status, error) => { if (done) return; done = true; resolve({ ms: Number(process.hrtime.bigint() - t0) / 1e6, status, error }); };
    const req = lib.request({ host: url.hostname, port: url.port, path, method: "GET", agent, headers: { "user-agent": "licensehub-load/1", "accept-encoding": process.env.LOAD_ENCODING ?? "gzip", ...headers } }, (res) => {
      res.on("data", () => {});
      res.on("end", () => finish(res.statusCode));
      res.on("error", (e) => finish(0, e.code ?? e.message));
    });
    req.setTimeout(TIMEOUT_MS, () => { finish(0, "timeout"); req.destroy(); });
    req.on("error", (e) => finish(0, e.code ?? e.message));
    req.end();
  });
}

// Discover real URLs from the site itself, so the run works on any catalogue.
async function discover() {
  const get = (p) => new Promise((resolve, reject) => lib.get({ host: url.hostname, port: url.port, path: p, agent: new lib.Agent() }, (res) => { let s = ""; res.setEncoding("utf8"); res.on("data", (d) => (s += d)); res.on("end", () => resolve({ status: res.statusCode, body: s })); }).on("error", reject));
  const sm = await get("/sitemap.xml");
  const locs = [...sm.body.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]).pathname);
  const products = locs.filter((p) => /^\/products\/[^/]+$/.test(p));
  const publishers = locs.filter((p) => /^\/publishers\/[^/]+$/.test(p));
  const cats = [...(await get("/categories")).body.matchAll(/href="(\/products\?category=[^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));
  if (!products.length) throw new Error("no product URLs in the sitemap");
  return { products, publishers, categories: [...new Set(cats)] };
}

const terms = ["office", "windows", "adobe", "security", "antivirus", "design", "pro", "server"];
const pick = (a) => a[Math.floor(Math.random() * a.length)];
function makeMix(site) {
  // [weight, label, () => path]
  return [
    [25, "home", () => "/"],
    [15, "listing", () => "/products"],
    [15, "category", () => (site.categories.length ? pick(site.categories) : "/products")],
    [30, "product", () => pick(site.products)],
    [5, "publisher", () => (site.publishers.length ? pick(site.publishers) : "/publishers")],
    [8, "search", () => `/products?q=${pick(terms)}`],
    [2, "health", () => "/api/health"],
  ];
}
function chooser(mix) {
  const total = mix.reduce((a, m) => a + m[0], 0);
  return () => { let r = Math.random() * total; for (const m of mix) { if ((r -= m[0]) <= 0) return m; } return mix[0]; };
}

function pct(sorted, p) { return sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] : NaN; }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// CPU / memory of the server process(es) (Windows; --pid takes one id or a comma-separated list, summed). Sampled through PowerShell every 3 s; absent when --pid is not given.
function sampleServer(pid) {
  const ids = String(pid).split(",").map(Number).filter(Number.isInteger).join(",");
  const script = `$p=Get-Process -Id ${ids} -ErrorAction SilentlyContinue; if($p){"$(($p|ForEach-Object {$_.TotalProcessorTime.TotalSeconds}|Measure-Object -Sum).Sum) $(($p|Measure-Object WorkingSet64 -Sum).Sum)"}`;
  return new Promise((resolve) => execFile("powershell", ["-NoProfile", "-Command", script], { timeout: 5000 }, (e, out) => {
    const [cpu, ws] = String(out).trim().split(" ").map(Number);
    resolve(e || !Number.isFinite(cpu) ? null : { t: Date.now(), cpu, ws });
  }));
}

async function runLevel(vus, mix) {
  const choose = chooser(mix);
  const samples = []; // {label, ms, status, error}
  let measuring = false;
  let stop = false;

  const vu = async (i) => {
    await sleep((rampS * 1000 * i) / vus); // spread the starts over the ramp
    const headers = { "x-forwarded-for": `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}` }; // each VU is its own client address (as real visitors are)
    while (!stop) {
      const [, label, path] = choose();
      const r = await request(path(), headers);
      if (measuring) samples.push({ label, ...r });
      if (thinkMs > 0) await sleep(thinkMs * (0.5 + Math.random()));
      else await sleep(0);
    }
  };
  const vusP = Array.from({ length: vus }, (_, i) => vu(i));
  await sleep(rampS * 1000 + 1000);
  const cpuA = serverPid ? await sampleServer(serverPid) : null;
  const gen0 = process.cpuUsage();
  measuring = true;
  const tWin = Date.now();
  const mon = [];
  const monTimer = serverPid ? setInterval(async () => { const s = await sampleServer(serverPid); if (s) mon.push(s); }, 3000) : null;
  await sleep(durationS * 1000);
  measuring = false;
  const winS = (Date.now() - tWin) / 1000;
  const gen1 = process.cpuUsage(gen0);
  const cpuB = serverPid ? await sampleServer(serverPid) : null;
  if (monTimer) clearInterval(monTimer);
  stop = true;
  await Promise.race([Promise.all(vusP), sleep(TIMEOUT_MS + 2000)]);

  const ok = samples.filter((s) => s.status > 0 && s.status < 500 && s.status !== 429 && s.status !== 404);
  const rateLimited = samples.filter((s) => s.status === 429).length;
  const failed = samples.filter((s) => s.status === 0 || s.status >= 500);
  const badStatus = samples.filter((s) => s.status === 404);
  const lat = samples.filter((s) => s.status > 0).map((s) => s.ms).sort((a, b) => a - b);
  const errKinds = {};
  for (const f of failed) { const k = f.status === 0 ? f.error : `HTTP ${f.status}`; errKinds[k] = (errKinds[k] ?? 0) + 1; }
  const byLabel = {};
  for (const l of new Set(samples.map((s) => s.label))) {
    const ls = samples.filter((s) => s.label === l && s.status > 0).map((s) => s.ms).sort((a, b) => a - b);
    byLabel[l] = { n: samples.filter((s) => s.label === l).length, p50: +pct(ls, 50).toFixed(1), p95: +pct(ls, 95).toFixed(1), p99: +pct(ls, 99).toFixed(1) };
  }
  const total = samples.length;
  const serverCpuPct = cpuA && cpuB ? ((cpuB.cpu - cpuA.cpu) / ((cpuB.t - cpuA.t) / 1000)) * 100 : null; // % of ONE core
  return {
    vus, thinkMs, windowS: +winS.toFixed(1), requests: total,
    throughputRps: +(total / winS).toFixed(1),
    okRps: +(ok.length / winS).toFixed(1),
    p50: +pct(lat, 50).toFixed(1), p95: +pct(lat, 95).toFixed(1), p99: +pct(lat, 99).toFixed(1), max: +(lat[lat.length - 1] ?? NaN).toFixed(1),
    errors: failed.length, errorRatePct: total ? +((failed.length / total) * 100).toFixed(3) : null, errKinds,
    rateLimited, unexpected404: badStatus.length,
    serverCpuPctOfOneCore: serverCpuPct === null ? null : +serverCpuPct.toFixed(0),
    serverWorkingSetMB: mon.length ? +(Math.max(...mon.map((m) => m.ws)) / 1048576).toFixed(0) : null,
    generatorCpuPctOfOneCore: +(((gen1.user + gen1.system) / 1e6 / winS) * 100).toFixed(0),
    byLabel,
  };
}

const site = await discover();
const mix = makeMix(site);
console.log(`target ${base} | ${site.products.length} products, ${site.publishers.length} publishers, ${site.categories.length} categories | host ${os.cpus().length} logical CPUs, ${(os.totalmem() / 2 ** 30).toFixed(1)} GB RAM | think ${thinkMs} ms | window ${durationS} s after ${rampS} s ramp`);
const results = [];
for (const vus of levels) {
  await request("/", {}); // settle: the first request after a quiet period may refill a cache
  const r = await runLevel(vus, mix);
  results.push(r);
  console.log(`${String(vus).padStart(5)} VUs | ${String(r.throughputRps).padStart(7)} req/s | p50 ${String(r.p50).padStart(7)} p95 ${String(r.p95).padStart(7)} p99 ${String(r.p99).padStart(7)} max ${String(r.max).padStart(7)} ms | errors ${r.errors} (${r.errorRatePct}%) ${JSON.stringify(r.errKinds)} | 429 ${r.rateLimited} | 404 ${r.unexpected404} | server CPU ${r.serverCpuPctOfOneCore ?? "n/a"}% of 1 core, RSS ${r.serverWorkingSetMB ?? "n/a"} MB | generator CPU ${r.generatorCpuPctOfOneCore}%`);
  await sleep(4000); // let queues drain between levels
}
if (outFile) writeFileSync(outFile, JSON.stringify({ at: new Date().toISOString(), base, thinkMs, durationS, rampS, host: { cpus: os.cpus().length, model: os.cpus()[0]?.model, ramGB: +(os.totalmem() / 2 ** 30).toFixed(1), node: process.version, platform: process.platform }, results }, null, 2));
agent.destroy();
process.exit(0);

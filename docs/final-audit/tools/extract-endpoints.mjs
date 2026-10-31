// Static inventory: every route file -> exported methods -> handler key -> declared gates in the builder source.
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
const ROOT = process.argv[2];
const files = (d) => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? files(p) : n === "route.ts" ? [p] : []; });
const src = { admin: readFileSync(join(ROOT, "src/server/admin/api.ts"), "utf8"), shop: readFileSync(join(ROOT, "src/server/services/handlers.ts"), "utf8"), auth: readFileSync(join(ROOT, "src/server/services/authHandlers.ts"), "utf8") };
function block(text, key) {
  const m = new RegExp(`\\n\\s+${key}: `).exec(text);
  if (!m) return null;
  const start = m.index + 1;
  const rest = text.slice(start + 1);
  const next = /\n {4}(?:\/\*\*|\/\/|[a-zA-Z]+: |\.\.\.)/.exec(rest.slice(5));
  return text.slice(start, next ? start + 6 + next.index : undefined);
}
function gates(kind, key) {
  if (kind === "admin") {
    const b = block(src.admin, key) ?? "";
    const perm = (b.match(/"([a-z]+:[a-z]+)"/) || [])[1] ?? "?";
    return { auth: "admin", permission: perm, rateLimit: "-", commerce: "open" };
  }
  const b = block(kind === "shop" ? src.shop : src.auth, key) ?? "";
  const auth = (b.match(/auth: "(\w+)"/) || [])[1] ?? (key === "adminFallback" ? "admin" : "?");
  const perm = (b.match(/permission: "([a-z:]+)"/) || [])[1] ?? "-";
  const rl = [...b.matchAll(/name: "(\w+)", by: "(\w+)"/g)].map((m) => `${m[1]}/${m[2]}`).join(" + ") || "-";
  const commerce = kind === "auth" ? "open" : (b.match(/commerce: "(\w+)"/) || [])[1] ?? "gated";
  return { auth, permission: perm, rateLimit: rl, commerce };
}
const rows = [];
for (const f of files(join(ROOT, "src/app/api")).sort()) {
  const t = readFileSync(f, "utf8");
  const path = "/" + relative(join(ROOT, "src/app"), f).replace(/\/route\.ts$/, "");
  const kind = t.includes("buildAdminApi") ? "admin" : t.includes("buildAuthHandlers") ? "auth" : t.includes("buildHandlers") ? "shop" : "custom";
  for (const m of t.matchAll(/export (?:const|async function) (GET|POST|PATCH|DELETE|PUT)\b(?: = ([^;]+);)?/g)) {
    const expr = m[2] ?? "";
    const key = (expr.match(/\.(\w+)\s*$/) || [])[1] ?? (expr.match(/^\w+$/) ? "adminFallback" : "inline");
    const g = kind === "custom" ? { auth: "none", permission: "-", rateLimit: "-", commerce: "n/a (no route())" } : gates(kind, key);
    rows.push({ path, method: m[1], kind, key, ...g });
  }
}
writeFileSync(process.argv[3], JSON.stringify(rows, null, 1));
const c = (k) => rows.reduce((a, r) => ((a[r[k]] = (a[r[k]] ?? 0) + 1), a), {});
console.log(rows.length, "endpoints", c("auth"), c("kind"));
console.log(rows.filter((r) => r.auth === "?" || r.permission === "?").map((r) => `${r.method} ${r.path} ${r.key}`).join("\n") || "no unknowns");

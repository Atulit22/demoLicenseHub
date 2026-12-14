// Architecture and hygiene rules, checked from the source tree (no database needed):
//   API route files -> handlers -> repositories -> Prisma. Routes hold no Prisma; browser code never reaches
//   the server layer or the database client; the environment template matches what the code reads.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { errorFields, log, redact, scrub, setLogSink } from "./logger";

const ROOT = process.cwd();
const SRC = join(ROOT, "src");
const files = (dir: string, ext = /\.(ts|tsx)$/): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p, ext) : ext.test(n) ? [p] : [];
  });
const rel = (f: string) => relative(ROOT, f).replaceAll("\\", "/");
const code = (f: string) => readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

test("API route files hold no Prisma and no SQL: they only pick a handler", () => {
  const routes = files(join(SRC, "app", "api"), /route\.ts$/);
  assert.ok(routes.length >= 10);
  const offenders = routes.filter((f) => /prisma|\$queryRaw|\$transaction|from "@\/server\/repositories|generated\//i.test(code(f))).map(rel);
  assert.deepEqual(offenders, []);
});

test("only repositories, the seed, the client wrapper and test infrastructure import the Prisma client", () => {
  const allowed = (f: string) => /src\/server\/(repositories|db|testing)\//.test(rel(f)) || /\.(integration|test)\.ts$/.test(f);
  const offenders = files(SRC)
    .filter((f) => !allowed(f) && /generated\/prisma|from "@prisma\/client"|@prisma\/adapter/.test(code(f)))
    .map(rel);
  assert.deepEqual(offenders, []);
});

test("handlers and domain code do not import Prisma directly (they go through repositories)", () => {
  const offenders = [...files(join(SRC, "server", "services")), ...files(join(SRC, "server", "commerce"))]
    .filter((f) => !/\.(test|integration)\.ts$/.test(f) && f.split(/[\\/]/).pop() !== "errors.ts" && f.split(/[\\/]/).pop() !== "http.ts")
    .filter((f) => /from "\.\.\/db\/prisma"|generated\/prisma/.test(code(f)))
    .map(rel);
  assert.deepEqual(offenders, []);
});

test("browser code never imports the server layer or the database client", () => {
  const client = files(SRC).filter((f) => /^["']use client["']/.test(readFileSync(f, "utf8").trimStart()) || /src\/components\//.test(rel(f)));
  const offenders = client.filter((f) => /@\/server|\.\.\/server|generated\/prisma|@prisma/.test(code(f))).map(rel);
  assert.deepEqual(offenders, []);
  const pages = files(join(SRC, "app")).filter((f) => !/\/api\//.test(rel(f)) && /^["']use client["']/.test(readFileSync(f, "utf8").trimStart()));
  assert.deepEqual(pages.filter((f) => /@\/server/.test(code(f))).map(rel), []);
});

test("no database credential or secret is exposed through a NEXT_PUBLIC_ variable", () => {
  const publicVars = new Set(files(SRC).flatMap((f) => [...code(f).matchAll(/NEXT_PUBLIC_[A-Z0-9_]+/g)].map((m) => m[0])));
  assert.deepEqual([...publicVars].sort(), ["NEXT_PUBLIC_SITE_URL", "NEXT_PUBLIC_STORE_CURRENCY"]); // the shop currency is a display setting, not a secret
  const template = readFileSync(join(ROOT, ".env.example"), "utf8");
  assert.equal(/NEXT_PUBLIC_(DATABASE|PAYMENT|ENCRYPTION|SECRET|KEY)/.test(template), false);
});

test(".env.example lists exactly the variables the code reads, with no values filled in", () => {
  const template = readFileSync(join(ROOT, ".env.example"), "utf8");
  const documented = [...template.matchAll(/^([A-Z][A-Z0-9_]+)=(.*)$/gm)];
  const names = documented.map((m) => m[1]).sort();
  const read = new Set(
    files(SRC)
      .filter((f) => !/\.(test|integration)\.ts$/.test(f) && !/src\/server\/testing\//.test(rel(f)))
      .flatMap((f) => [...code(f).matchAll(/\b(?:env|process\.env)\.([A-Z][A-Z0-9_]+)/g)].map((m) => m[1])),
  );
  for (const v of ["CATALOGUE_APPROVED_DIR"]) read.delete(v); // optional build/runtime override documented in data/catalogue/README.md
  read.delete("NODE_ENV");
  read.delete("FULFILMENT_MODE"); // REMOVED setting: config.ts and envCheck.ts read it only to refuse it (fulfilment is always manual), so it is deliberately not documented
  read.delete("NEXT_RUNTIME"); // set by Next itself (tells the catalogue it runs under Next, where its cache exists)
  read.delete("NEXT_PHASE"); // set by Next itself (commerce/config.ts stays quiet while `next build` prerenders)
  for (const v of ["NETLIFY", "AWS_LAMBDA_FUNCTION_NAME", "URL"]) read.delete(v); // set by the Netlify platform itself (docs/NETLIFY.md), never by an operator
  assert.deepEqual(names, [...read].sort());
  for (const m of documented) assert.equal(m[2].trim() === "" || m[2].trim() === "false", true, `${m[1]} must not ship a value`);
});

test(".env files are ignored by git and none is present in the project", () => {
  const ignore = readFileSync(join(ROOT, ".gitignore"), "utf8");
  assert.match(ignore, /^\.env$/m);
  assert.match(ignore, /^!\.env\.example$/m);
  assert.match(ignore, /^\/generated$/m);
  assert.equal(existsSync(join(ROOT, ".env")), false);
});

test("Prisma migrations: every migration is applied in order and the lock file names PostgreSQL", () => {
  const dirs = readdirSync(join(ROOT, "prisma", "migrations"), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  assert.deepEqual([...dirs].sort(), dirs.sort());
  assert.ok(dirs.every((d) => /^\d{14}_[a-z0-9_]+$/.test(d) && existsSync(join(ROOT, "prisma", "migrations", d, "migration.sql"))));
  assert.match(readFileSync(join(ROOT, "prisma", "migrations", "migration_lock.toml"), "utf8"), /provider = "postgresql"/);
});

// ---------- logging ----------

test("log lines are structured JSON and secrets are redacted by key name, at any depth", () => {
  const lines: string[] = [];
  const restore = setLogSink((l) => lines.push(l));
  try {
    log("warn", "test.event", { orderId: "o1", password: "hunter2", nested: { licenceKey: "KEY-123", paymentSecret: "s", ok: 1 }, list: [{ token: "t" }], authorization: "Bearer x", keyCiphertext: "v1.a.b.c" });
  } finally {
    restore();
  }
  const entry = JSON.parse(lines[0]);
  assert.deepEqual([entry.level, entry.event, entry.orderId, entry.nested.ok], ["warn", "test.event", "o1", 1]);
  for (const secret of ["hunter2", "KEY-123", "Bearer x", "v1.a.b.c"]) assert.equal(lines[0].includes(secret), false, secret);
  assert.deepEqual([entry.password, entry.nested.licenceKey, entry.list[0].token, entry.authorization], Array(4).fill("[redacted]"));
  assert.equal(JSON.stringify(redact({ a: { b: { c: { d: { e: { f: 1 } } } } } })).includes("truncated"), true);
});

test("error messages are scrubbed of connection strings and credentials before logging", () => {
  assert.equal(scrub("connect failed postgresql://admin:hunter2@db:5432/prod"), "connect failed [url]");
  assert.equal(scrub("bad ENCRYPTION_KEY=abc123 and password: hunter2"), "bad [redacted] and [redacted]");
  const f = errorFields(Object.assign(new Error("boom\nsecond line with SELECT * FROM x"), { code: "P1001" }));
  assert.deepEqual(f, { error: "Error", code: "P1001", message: "boom" });
  assert.deepEqual(errorFields("nope"), { error: "non-error thrown" });
});

test("the storefront reads PostgreSQL at runtime: the approved catalogue JSON is only a seed / import / test source", () => {
  const text = (f: string) => readFileSync(f, "utf8");
  // 1. the repository the storefront serves is the database one, with no JSON fallback
  const source = text(join(SRC, "lib", "catalogue", "source.ts")).replace(/^\s*\/\/.*$/gm, "");
  assert.match(source, /createStorefrontRepository\(getDb\(\)\)/);
  assert.equal(/loadApprovedCatalogue|createInMemoryRepository|approved\//.test(source), false);
  // 2. nothing that serves the storefront reads the JSON loader
  const readers = files(SRC).filter((f) => !/\.(test|integration)\.ts$/.test(f) && /loadApprovedCatalogue/.test(text(f))).map(rel);
  assert.deepEqual(readers, ["src/lib/catalogue/approved.ts"], "only the loader itself may mention it");
  // 3. next.config.ts no longer reads the catalogue files (slug aliases come from the database)
  assert.equal(/approved|products\.json/.test(text(join(ROOT, "next.config.ts"))), false);
});

// Regression (Phase A, task 1): /admin/publishers/new and /admin/categories/new crashed ("Functions cannot be passed directly to Client
// Components") because a Server Component page passed `redirectTo={(id) => ...}` to a client form. React cannot serialise a function across
// that boundary, and no test visited those pages. A page, layout or template that is a Server Component must never pass an inline function as
// a prop value; pass data (a string, a number, a plain object) and let the client component build the behaviour.
test("Server Component pages and layouts pass no inline function as a prop value", () => {
  const serverFiles = files(join(SRC, "app"), /(page|layout|template|not-found|error|loading)\.tsx$/).filter((f) => !/^["']use client["']/.test(readFileSync(f, "utf8").trimStart()));
  assert.ok(serverFiles.length > 30, "the scan must actually cover the app's pages");
  const arrowProp = /=\{\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/;
  const offenders = serverFiles.filter((f) => arrowProp.test(code(f))).map(rel);
  assert.deepEqual(offenders, []);
  // the detector itself can fail: it recognises the exact shape that crashed
  assert.ok(arrowProp.test('<NamedForm redirectTo={(id) => `/x/${id}`} />'));
  assert.ok(arrowProp.test("<Form onDone={async () => {}} />"));
  assert.equal(arrowProp.test('<NamedForm redirectBase="/admin/publishers" />'), false);
});

test("NamedForm takes a plain redirectBase string (a function prop cannot cross the server/client boundary)", () => {
  const form = readFileSync(join(SRC, "components", "admin", "CatalogueForms.tsx"), "utf8");
  assert.match(form, /redirectBase\?: string/);
  assert.equal(/redirectTo/.test(form), false);
  for (const page of ["publishers", "categories"]) assert.match(readFileSync(join(SRC, "app", "admin", "(console)", page, "new", "page.tsx"), "utf8"), new RegExp(`redirectBase="/admin/${page}"`));
});

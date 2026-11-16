import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { checkCustomerEmail, DEMO_PRODUCTS, demoKey, evaluateDemoTarget, fixturesTargetProblem, generateDemoPassword, isDemoKey, isSyntheticEmail } from "./demoSafety";
import { validatePassword } from "../auth/policy";
import { checkKeyShape } from "../admin/licenceImport";

const KEY = Buffer.alloc(32, 9).toString("base64");
const base = { DATABASE_URL: "postgresql://u:p@localhost:5432/licensehub_demo", ENCRYPTION_KEY: KEY };
const ok = { database: "licensehub_demo" };

test("a local database named for the demo and typed back is accepted", () => {
  const t = evaluateDemoTarget(base, ok);
  assert.deepEqual(t.errors, []);
  assert.equal(t.ok, true);
  assert.equal(t.dbName, "licensehub_demo");
});

test("refuses a database whose name does not say demo, or looks like production", () => {
  for (const name of ["licensehub", "licensehub_prod", "postgres", "demo_production", "demo_live", "LICENSEHUB_PROD"]) {
    const t = evaluateDemoTarget({ ...base, DATABASE_URL: `postgresql://u:p@localhost/${name}` }, { database: name });
    assert.equal(t.ok, false, name);
  }
});

test("requires the database name to be typed back exactly (a typo or pasted production URL is refused)", () => {
  assert.equal(evaluateDemoTarget(base, {}).ok, false);
  assert.equal(evaluateDemoTarget(base, { database: "licensehub_demo2" }).ok, false);
  assert.equal(evaluateDemoTarget({ ...base, DATABASE_URL: "postgresql://u:p@localhost/other_demo" }, ok).ok, false);
});

test("refuses NODE_ENV=production", () => {
  const t = evaluateDemoTarget({ ...base, NODE_ENV: "production" }, ok);
  assert.equal(t.ok, false);
  assert.match(t.errors.join(), /NODE_ENV=production/);
});

test("a remote database needs --allow-remote", () => {
  const env = { ...base, DATABASE_URL: "postgresql://u:p@db.example.net:5432/licensehub_demo" };
  assert.equal(evaluateDemoTarget(env, ok).ok, false);
  assert.equal(evaluateDemoTarget(env, { ...ok, allowRemote: true }).ok, true);
});

test("fails closed on a missing or malformed DATABASE_URL and a missing or short ENCRYPTION_KEY", () => {
  assert.equal(evaluateDemoTarget({ ENCRYPTION_KEY: KEY }, ok).ok, false);
  assert.equal(evaluateDemoTarget({ ...base, DATABASE_URL: "not a url" }, ok).ok, false);
  assert.equal(evaluateDemoTarget({ ...base, ENCRYPTION_KEY: undefined }, ok).ok, false);
  assert.equal(evaluateDemoTarget({ ...base, ENCRYPTION_KEY: Buffer.alloc(16).toString("base64") }, ok).ok, false);
  assert.equal(evaluateDemoTarget({ ...base, ENCRYPTION_KEY: undefined }, ok, { needsEncryptionKey: false }).ok, true, "reset does not need the key");
});

test("the fake payment provider is refused on any non-local site, allowed only on localhost", () => {
  const fake = { ...base, PAYMENT_PROVIDER: "fake" };
  assert.equal(evaluateDemoTarget(fake, ok).ok, false, "no site URL");
  assert.equal(evaluateDemoTarget({ ...fake, NEXT_PUBLIC_SITE_URL: "https://demo.example.net" }, ok).ok, false);
  assert.equal(evaluateDemoTarget({ ...fake, NEXT_PUBLIC_SITE_URL: "https://localhost.evil.example" }, ok).ok, false, "a lookalike host is not local");
  assert.equal(evaluateDemoTarget({ ...fake, NEXT_PUBLIC_SITE_URL: "http://localhost:3000" }, ok).ok, true);
});

test("a Stripe LIVE key is always refused; only test keys pass", () => {
  for (const live of ["sk_live_abc", "rk_live_abc", "SK_LIVE_abc"]) {
    assert.equal(evaluateDemoTarget({ ...base, PAYMENT_PROVIDER: "stripe", PAYMENT_SECRET_KEY: live }, ok).ok, false, live);
    assert.equal(evaluateDemoTarget({ ...base, PAYMENT_SECRET_KEY: live }, ok).ok, false, `${live} with no provider named`);
  }
  assert.equal(evaluateDemoTarget({ ...base, PAYMENT_PROVIDER: "stripe", PAYMENT_SECRET_KEY: "sk_test_abc" }, ok).ok, true);
  assert.equal(evaluateDemoTarget({ ...base, PAYMENT_PROVIDER: "stripe", PAYMENT_SECRET_KEY: "something_else" }, ok).ok, false);
  const none = evaluateDemoTarget({ ...base, PAYMENT_PROVIDER: "stripe" }, ok);
  assert.equal(none.ok, true);
  assert.equal(none.warnings.length, 1);
});

test("error messages never contain the credentials from DATABASE_URL, the encryption key or the payment secret", () => {
  const t = evaluateDemoTarget({ DATABASE_URL: "postgresql://admin:hunter2secret@db.example.net/prod", ENCRYPTION_KEY: KEY, PAYMENT_SECRET_KEY: "sk_live_topsecret99", NODE_ENV: "production" }, {});
  const text = [...t.errors, ...t.warnings].join("\n");
  assert.equal(t.ok, false);
  for (const secret of ["hunter2secret", KEY, "topsecret99"]) assert.equal(text.includes(secret), false, secret);
});

test("generated passwords are unique, long, pass the real password policy and are not a fixed or fixture value", () => {
  const seen = new Set<string>();
  for (let i = 0; i < 500; i++) {
    const p = generateDemoPassword();
    assert.equal(p.length, 27);
    assert.equal(validatePassword(p).ok, true);
    assert.equal(seen.has(p), false, "duplicate password");
    seen.add(p);
  }
  for (const known of ["fixture-admin-dev-password", "fixture-customer-dev-password"]) assert.equal(seen.has(known), false);
});

test("the generated alphabet is used evenly (no character is favoured by modulo bias)", () => {
  const counts = new Map<string, number>();
  for (let i = 0; i < 4000; i++) for (const ch of generateDemoPassword().slice(0, 24)) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  assert.equal(counts.size, 56);
  const values = [...counts.values()];
  assert.ok(Math.max(...values) / Math.min(...values) < 1.25, `skewed: ${Math.min(...values)}..${Math.max(...values)}`);
});

test("synthetic keys are clearly demo keys, unique, and accepted by the real importer's shape rules", () => {
  const all: string[] = [];
  for (const p of DEMO_PRODUCTS) for (let i = 1; i <= p.keys; i++) all.push(demoKey(p.sku, i));
  assert.equal(new Set(all).size, all.length);
  for (const k of all) {
    assert.equal(isDemoKey(k), true, k);
    assert.equal(checkKeyShape(k), null, k);
  }
  assert.equal(isDemoKey("ABCDE-12345-FGHIJ-67890-KLMNO"), false);
});

test("every demo product is named and SKU'd as a demo", () => {
  for (const p of DEMO_PRODUCTS) {
    assert.match(p.id, /^demo-/);
    assert.match(p.sku, /^DEMO-/);
    assert.match(p.name, /^Demo /);
  }
});

test("the demo customer must be on a reserved domain; real mailbox domains are refused", () => {
  for (const e of ["demo.customer@example.test", "a@example.com", "a@mail.example.org", "a@x.invalid", "a@shop.test"]) assert.equal(checkCustomerEmail(e), null, e);
  for (const e of ["a@gmail.com", "a@example.com.evil.io", "a@notexample.com", "a@test.com", "someone@company.co.uk"]) assert.notEqual(checkCustomerEmail(e), null, e);
  assert.equal(isSyntheticEmail("A@Example.COM"), true);
});

// ---- the scripts themselves: refusal happens before any connection, with no credential in the output ----

function runScript(script: string, env: Record<string, string>, args: string[]) {
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(DATABASE_URL|ENCRYPTION_KEY|PAYMENT_|NEXT_PUBLIC_|NODE_ENV)/.test(k)) clean[k] = v;
  return spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--import", "./scripts/register-alias.mjs", script, ...args], {
    cwd: process.cwd(), env: { ...clean, ...env } as NodeJS.ProcessEnv, encoding: "utf8", timeout: 60_000,
  });
}

test("db:seed-demo refuses a production-looking target with exit 1, before connecting, and leaks no secret", () => {
  const r = runScript("scripts/seed-demo.ts", { DATABASE_URL: "postgresql://admin:hunter2secret@127.0.0.1:1/licensehub_prod", ENCRYPTION_KEY: KEY, PAYMENT_SECRET_KEY: "sk_live_topsecret99" }, ["--database", "licensehub_prod", "--admin-email", "admin@example.test"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /refusing to run/);
  for (const s of ["hunter2secret", "topsecret99", KEY]) assert.equal((r.stdout + r.stderr).includes(s), false, s);
});

test("db:seed-demo and db:reset-demo refuse without the typed-back database name", () => {
  const env = { DATABASE_URL: "postgresql://u:p@127.0.0.1:1/licensehub_demo", ENCRYPTION_KEY: KEY };
  const seed = runScript("scripts/seed-demo.ts", env, ["--admin-email", "admin@example.test"]);
  assert.equal(seed.status, 1);
  assert.match(seed.stderr, /--database licensehub_demo/);
  const reset = runScript("scripts/reset-demo.ts", env, []);
  assert.equal(reset.status, 1);
  assert.match(reset.stderr, /--database licensehub_demo/);
});

test("db:seed-demo refuses a real-looking customer email and the fake provider on a public site", () => {
  const env = { DATABASE_URL: "postgresql://u:p@127.0.0.1:1/licensehub_demo", ENCRYPTION_KEY: KEY };
  const mail = runScript("scripts/seed-demo.ts", env, ["--database", "licensehub_demo", "--admin-email", "admin@example.test", "--customer-email", "someone@gmail.com"]);
  assert.equal(mail.status, 1);
  assert.match(mail.stderr, /reserved domain/);
  const fake = runScript("scripts/seed-demo.ts", { ...env, PAYMENT_PROVIDER: "fake", NEXT_PUBLIC_SITE_URL: "https://demo.example.net" }, ["--database", "licensehub_demo", "--admin-email", "admin@example.test"]);
  assert.equal(fake.status, 1);
  assert.match(fake.stderr, /fake payment provider/);
});

test("db:seed-demo --dry-run on a valid target writes nothing and prints no password", () => {
  const r = runScript("scripts/seed-demo.ts", { DATABASE_URL: "postgresql://u:p@127.0.0.1:1/licensehub_demo", ENCRYPTION_KEY: KEY }, ["--database", "licensehub_demo", "--admin-email", "admin@example.test", "--dry-run"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /dry run/);
  assert.doesNotMatch(r.stdout, /SHOWN ONCE/);
});

test("the demo scripts contain no hard-coded password, key or Stripe secret, and use the generator", () => {
  for (const f of ["scripts/seed-demo.ts", "scripts/reset-demo.ts", "src/server/demo/demoSafety.ts", "src/server/repositories/demoData.ts"]) {
    const src = readFileSync(join(process.cwd(), f), "utf8");
    assert.doesNotMatch(src, /sk_(live|test)_[A-Za-z0-9]{6,}/, f);
    assert.doesNotMatch(src, /password\s*[:=]\s*["'`][^"'`]{6,}["'`]/i, `${f}: literal password`);
    assert.doesNotMatch(src, /fixture-(admin|customer)-dev-password/, f);
  }
  assert.match(readFileSync(join(process.cwd(), "scripts/seed-demo.ts"), "utf8"), /generateDemoPassword\(\)/);
});

test("db:fixtures (known passwords) refuses demo, staging and production database names, and is wired into the script", () => {
  for (const name of ["licensehub_demo", "licensehub_prod", "licensehub_production", "lh_staging", "live_db", "Demo"]) assert.notEqual(fixturesTargetProblem(name), null, name);
  for (const name of ["licensehub_dev", "licensehub_e2e_throwaway", "licensehub_test"]) assert.equal(fixturesTargetProblem(name), null, name);
  const script = readFileSync(join(process.cwd(), "scripts/dev-fixtures.ts"), "utf8");
  assert.match(script, /fixturesTargetProblem\(/);
  assert.ok(script.indexOf("fixturesTargetProblem(") < script.indexOf("appendFileSync(envFile"), "the check runs before anything is written");
});

test("the target guard runs before the database client is imported in both demo scripts", () => {
  for (const f of ["scripts/seed-demo.ts", "scripts/reset-demo.ts"]) {
    const src = readFileSync(join(process.cwd(), f), "utf8");
    assert.ok(src.indexOf("evaluateDemoTarget(process.env") < src.indexOf("db/prisma.ts"), f);
  }
});

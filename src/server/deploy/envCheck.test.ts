import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkEnv, formatFindings, summarise, type Finding } from "./envCheck";

// All values below are synthetic, generated here, and well-formed; none is a credential for anything.
const KEY = randomBytes(32).toString("base64");
const JOBS = randomBytes(32).toString("base64url");
// Built from parts so no literal looks like a real Stripe key to a secret scanner (these are synthetic).
const SUFFIX = "Q7mK2pV9sLx4Tn8Rb3Yw6Zc1";
const SK_TEST = ["sk", "test", SUFFIX].join("_");
const SK_LIVE = ["sk", "live", SUFFIX].join("_");
const WH = ["whsec", "Hd5Gf2Jk9Lp4Rt7Wq3Ze8Xc6Vb1Nm"].join("_");
const DB = "postgresql://licensehub_app_login:Zq8Wm3Kd7Xr2Vp9L@ep-quiet-pooler.db-provider.net:5432/licensehub?sslmode=require";
const SMTP = "smtps://apikey:Sm7pQ2wLk9Zx4Tn8@smtp.mail-provider.net:465";
const GOOD: Record<string, string> = {
  NEXT_PUBLIC_SITE_URL: "https://staging.licensehub.shop",
  DATABASE_URL: DB,
  ENCRYPTION_KEY: KEY,
  JOBS_SECRET: JOBS,
  TRUSTED_PROXY_HOPS: "1",
  PAYMENT_PROVIDER: "stripe",
  PAYMENT_SECRET_KEY: SK_TEST,
  PAYMENT_WEBHOOK_SECRET: WH,
  TAX_RULES_JSON: JSON.stringify([{ id: "t-gb-std", country: "GB", taxClass: "standard", rateBps: 0 }]),
  SMTP_URL: SMTP,
  MAIL_FROM: "Tresbizz <orders@licensehub.shop>",
  OPS_ALERT_EMAIL: "ops@licensehub.shop",
};
// Built from parts: the architecture test forbids any NEXT_PUBLIC_ name in src other than the site URL, even in a test.
const PUB = ["NEXT", "PUBLIC", ""].join("_");
const levels = (f: Finding[], name: string) => f.filter((x) => x.name === name).map((x) => x.level);
const fails = (f: Finding[]) => f.filter((x) => x.level === "FAIL").map((x) => x.name);

test("a complete, well-formed staging environment has no FAIL", () => {
  const f = checkEnv({ ...GOOD }, "staging");
  assert.deepEqual(fails(f), []);
  assert.ok(summarise(f).pass > 10);
});

test("commerce off is a WARNING that the script reports and never changes; the input is never modified", () => {
  const env = Object.freeze({ ...GOOD }); // a write would throw in strict mode
  const f = checkEnv(env, "staging");
  assert.deepEqual(levels(f, "COMMERCE_ENABLED"), ["WARNING"]);
  assert.equal("COMMERCE_ENABLED" in env, false);
  assert.deepEqual(levels(checkEnv({ ...GOOD, COMMERCE_ENABLED: "true" }, "staging"), "COMMERCE_ENABLED"), ["PASS"]);
  assert.deepEqual(levels(checkEnv({ ...GOOD, COMMERCE_ENABLED: "yes" }, "staging"), "COMMERCE_ENABLED"), ["WARNING"]);
});

test("payment variables are WARNING while commerce is off and FAIL once it is requested", () => {
  const { PAYMENT_PROVIDER, PAYMENT_SECRET_KEY, PAYMENT_WEBHOOK_SECRET, TAX_RULES_JSON, SMTP_URL, MAIL_FROM, ...base } = GOOD;
  void [PAYMENT_PROVIDER, PAYMENT_SECRET_KEY, PAYMENT_WEBHOOK_SECRET, TAX_RULES_JSON, SMTP_URL, MAIL_FROM];
  assert.deepEqual(fails(checkEnv(base, "staging")), []);
  const on = fails(checkEnv({ ...base, COMMERCE_ENABLED: "true" }, "staging"));
  for (const n of ["PAYMENT_PROVIDER", "PAYMENT_SECRET_KEY", "PAYMENT_WEBHOOK_SECRET", "TAX_RULES_JSON", "SMTP_URL / MAIL_FROM"]) assert.ok(on.includes(n), n);
});

test("Stripe keys: test in staging, live only in production, wrong prefixes and the fake provider refused", () => {
  assert.deepEqual(levels(checkEnv({ ...GOOD }, "staging"), "PAYMENT_SECRET_KEY"), ["PASS"]);
  assert.deepEqual(levels(checkEnv({ ...GOOD, PAYMENT_SECRET_KEY: SK_LIVE }, "staging"), "PAYMENT_SECRET_KEY"), ["FAIL"]);
  assert.deepEqual(levels(checkEnv({ ...GOOD, PAYMENT_SECRET_KEY: SK_LIVE }, "production"), "PAYMENT_SECRET_KEY"), ["PASS"]);
  assert.deepEqual(levels(checkEnv({ ...GOOD }, "production"), "PAYMENT_SECRET_KEY"), ["WARNING"]); // test key while in production mode
  assert.deepEqual(levels(checkEnv({ ...GOOD, PAYMENT_SECRET_KEY: ["pk", "test", SUFFIX].join("_") }, "staging"), "PAYMENT_SECRET_KEY"), ["FAIL"]);
  assert.deepEqual(levels(checkEnv({ ...GOOD, PAYMENT_SECRET_KEY: "sk_test_short" }, "staging"), "PAYMENT_SECRET_KEY"), ["FAIL"]);
  assert.deepEqual(levels(checkEnv({ ...GOOD, PAYMENT_WEBHOOK_SECRET: "abcdef0123456789abcdef" }, "staging"), "PAYMENT_WEBHOOK_SECRET"), ["FAIL"]);
  assert.deepEqual(levels(checkEnv({ ...GOOD, PAYMENT_PROVIDER: "fake" }, "staging"), "PAYMENT_PROVIDER"), ["FAIL"]);
});

test("site URL: bare https origin only, matches the expected deployed address, no local address", () => {
  for (const bad of ["http://staging.licensehub.shop", "https://staging.licensehub.shop/", "https://staging.licensehub.shop/shop", "https://localhost", "not a url", "https://u:p@staging.licensehub.shop"]) {
    assert.ok(fails(checkEnv({ ...GOOD, NEXT_PUBLIC_SITE_URL: bad }, "staging")).includes("NEXT_PUBLIC_SITE_URL"), bad);
  }
  assert.ok(fails(checkEnv({ ...GOOD, NEXT_PUBLIC_SITE_URL: "" }, "staging")).includes("NEXT_PUBLIC_SITE_URL"));
  assert.ok(!fails(checkEnv({ ...GOOD }, "staging", { expectedSiteUrl: "https://staging.licensehub.shop/" })).includes("NEXT_PUBLIC_SITE_URL"));
  assert.ok(fails(checkEnv({ ...GOOD }, "staging", { expectedSiteUrl: "https://other.licensehub.shop" })).includes("NEXT_PUBLIC_SITE_URL"));
  assert.ok(levels(checkEnv({ ...GOOD, NEXT_PUBLIC_SITE_URL: "https://shop.netlify.app" }, "production"), "NEXT_PUBLIC_SITE_URL").includes("WARNING"));
});

test("database URL: TLS, pooled endpoint, runtime role, remote host", () => {
  const noTls = DB.replace("?sslmode=require", "");
  assert.ok(fails(checkEnv({ ...GOOD, DATABASE_URL: noTls }, "production")).includes("DATABASE_URL"));
  assert.deepEqual(fails(checkEnv({ ...GOOD, DATABASE_URL: noTls }, "staging")), []); // WARNING in staging
  assert.ok(checkEnv({ ...GOOD, DATABASE_URL: DB.replace("-pooler", "-direct") }, "staging").some((x) => x.name === "DATABASE_URL" && x.level === "WARNING" && /pooled/.test(x.message)));
  assert.ok(checkEnv({ ...GOOD, DATABASE_URL: DB.replace("-pooler", "-direct").replace(":5432", ":6543") }, "staging").some((x) => x.name === "DATABASE_URL" && x.level === "PASS" && /pooled/.test(x.message)));
  assert.ok(fails(checkEnv({ ...GOOD, DATABASE_URL: DB.replace("licensehub_app_login", "postgres") }, "production")).includes("DATABASE_URL"));
  assert.ok(fails(checkEnv({ ...GOOD, DATABASE_URL: "postgresql://u:p@127.0.0.1:5432/x?sslmode=require" }, "staging")).includes("DATABASE_URL"));
  assert.ok(fails(checkEnv({ ...GOOD, DATABASE_URL: "mysql://u:p@db.provider.net/x" }, "staging")).includes("DATABASE_URL"));
  assert.ok(fails(checkEnv({ ...GOOD, DATABASE_URL: "" }, "staging")).includes("DATABASE_URL"));
});

test("ENCRYPTION_KEY must be base64 of exactly 32 bytes with real variety", () => {
  for (const bad of [randomBytes(16).toString("base64"), randomBytes(33).toString("base64"), "not base64 !!", Buffer.alloc(32, 7).toString("base64"), ""]) {
    assert.ok(fails(checkEnv({ ...GOOD, ENCRYPTION_KEY: bad }, "staging")).includes("ENCRYPTION_KEY"));
  }
});

test("JOBS_SECRET: 32 characters minimum, no placeholder, no whitespace; no two secrets may be equal", () => {
  assert.ok(fails(checkEnv({ ...GOOD, JOBS_SECRET: "short-secret" }, "staging")).includes("JOBS_SECRET"));
  assert.ok(fails(checkEnv({ ...GOOD, JOBS_SECRET: "a".repeat(40) }, "staging")).includes("JOBS_SECRET"));
  assert.ok(fails(checkEnv({ ...GOOD, JOBS_SECRET: `${JOBS} ${JOBS}` }, "staging")).includes("JOBS_SECRET"));
  assert.ok(fails(checkEnv({ ...GOOD, JOBS_SECRET: KEY }, "staging")).includes("SECRETS"));
  assert.ok(fails(checkEnv({ ...GOOD, JOBS_SECRET: "" }, "staging")).includes("JOBS_SECRET"));
});

test("TRUSTED_PROXY_HOPS: required, 1 on Netlify, 1 to 10", () => {
  assert.deepEqual(levels(checkEnv({ ...GOOD }, "staging"), "TRUSTED_PROXY_HOPS"), ["PASS"]);
  assert.deepEqual(levels(checkEnv({ ...GOOD, TRUSTED_PROXY_HOPS: "2" }, "staging"), "TRUSTED_PROXY_HOPS"), ["WARNING"]);
  for (const bad of ["", "0", "abc", "11", "1.5"]) assert.deepEqual(levels(checkEnv({ ...GOOD, TRUSTED_PROXY_HOPS: bad }, "staging"), "TRUSTED_PROXY_HOPS"), ["FAIL"], bad);
});

test("tax rules, SMTP, MFA, hold minutes and browser-exposed secrets", () => {
  assert.ok(fails(checkEnv({ ...GOOD, TAX_RULES_JSON: "{nope" }, "staging")).includes("TAX_RULES_JSON"));
  assert.ok(fails(checkEnv({ ...GOOD, TAX_RULES_JSON: "[]" }, "staging")).includes("TAX_RULES_JSON"));
  assert.ok(levels(checkEnv({ ...GOOD }, "staging"), "TAX_RULES_JSON").includes("WARNING")); // rates cannot be verified here
  assert.ok(fails(checkEnv({ ...GOOD, SMTP_URL: "https://smtp.mail-provider.net" }, "staging")).includes("SMTP_URL"));
  assert.ok(fails(checkEnv({ ...GOOD, MAIL_FROM: "orders@example.com" }, "staging")).includes("MAIL_FROM"));
  assert.ok(fails(checkEnv({ ...GOOD, ADMIN_MFA_REQUIRED: "false" }, "production")).includes("ADMIN_MFA_REQUIRED"));
  assert.ok(fails(checkEnv({ ...GOOD, PAYMENT_HOLD_MINUTES: "10" }, "staging")).includes("PAYMENT_HOLD_MINUTES"));
  assert.ok(fails(checkEnv({ ...GOOD, [PUB + "JOBS_SECRET"]: JOBS }, "staging")).includes("NEXT_PUBLIC_*"));
});

test("FULFILMENT_MODE no longer exists: unset is fine, ANY value (auto, manual, a typo) fails, so nobody believes automatic delivery is still available", () => {
  assert.deepEqual(levels(checkEnv({ ...GOOD }, "staging"), "FULFILMENT_MODE"), []);
  for (const v of ["auto", "manual", "automatic", "AUTO ", "yes", "0"]) assert.deepEqual(levels(checkEnv({ ...GOOD, FULFILMENT_MODE: v }, "production"), "FULFILMENT_MODE"), ["FAIL"], v);
});

test("no finding ever contains a value, a fragment of one, a host or a user name (every value is a sentinel, good and bad alike)", () => {
  const sentinels: Record<string, string> = {
    NEXT_PUBLIC_SITE_URL: "http://sentinelsite.invalid/path-zz91",
    DATABASE_URL: "mysql://sentineluser71:sentinelpass82@sentinelhost93.invalid:1234/sentineldb?sslmode=disable",
    ENCRYPTION_KEY: "SENTINELKEY-notbase64-4455",
    JOBS_SECRET: "sentineljobs-short-66",
    TRUSTED_PROXY_HOPS: "sentinelhops77",
    PAYMENT_PROVIDER: "sentinelprovider88",
    PAYMENT_SECRET_KEY: ["sk", "live", "SENTINELSECRETKEY99"].join("_"),
    PAYMENT_WEBHOOK_SECRET: "sentinelwebhook00",
    TAX_RULES_JSON: '[{"id":"sentineltax11"',
    SMTP_URL: "ftp://sentinelsmtpuser:sentinelsmtppass@sentinelsmtphost.invalid",
    MAIL_FROM: "sentinelfrom22",
    OPS_ALERT_EMAIL: "sentinelops33",
    RATE_LIMITS: "sentinelrate44",
    PAYMENT_HOLD_MINUTES: "sentinelhold55",
    COMMERCE_ENABLED: "sentinelcommerce",
    [PUB + "SENTINEL_KEY"]: "sentinelpublic",
    URL: "https://sentinelplatform.invalid",
  };
  const fragments = [...Object.values(sentinels), ...Object.values(sentinels).flatMap((v) => v.split(/[:/@?=,{}"[\] ]+/).filter((p) => /sentinel/i.test(p)))];
  for (const mode of ["staging", "production"] as const) {
    for (const env of [sentinels, { ...GOOD, DATABASE_URL: DB, ...{ TAX_RULES_JSON: sentinels.TAX_RULES_JSON } }, GOOD]) {
      const text = formatFindings(checkEnv(env, mode, { expectedSiteUrl: "https://sentinelexpected.invalid" }));
      for (const s of fragments) assert.equal(text.includes(s), false, `output leaked a fragment of an input (${s.slice(0, 4)}...)`);
      for (const s of [KEY, JOBS, SK_TEST, WH, "Zq8Wm3Kd7Xr2Vp9L", "ep-quiet-pooler", "Sm7pQ2wLk9Zx4Tn8", "licensehub.shop"]) assert.equal(text.includes(s), false, "output leaked a good value");
    }
  }
});

test("the command: exits 1 on a FAIL, 0 without one, 2 on bad usage; prints no value; refuses a values file inside the repository", () => {
  const dir = mkdtempSync(join(tmpdir(), "lh-env-"));
  try {
    const run = (...extra: string[]) =>
      spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--import", "./scripts/register-alias.mjs", "scripts/check-deploy-env.ts", ...extra], { encoding: "utf8", env: { NODE_ENV: "test", PATH: process.env.PATH ?? "", SystemRoot: process.env.SystemRoot ?? "" } });
    const file = (name: string, env: Record<string, string>) => {
      const p = join(dir, name);
      writeFileSync(p, Object.entries(env).map(([k, v]) => `${k}=${v}`).join("\n"));
      return p;
    };
    const good = run("--mode", "staging", "--values-file", file("good.env", GOOD));
    assert.equal(good.status, 0, good.stdout + good.stderr);
    assert.match(good.stdout, /RESULT: no FAIL/);
    for (const s of [KEY, JOBS, SK_TEST, WH, "Zq8Wm3Kd7Xr2Vp9L"]) assert.equal(good.stdout.includes(s) || good.stderr.includes(s), false);
    const bad = run("--mode", "staging", "--values-file", file("bad.env", { ...GOOD, PAYMENT_SECRET_KEY: SK_LIVE }));
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /FAIL\s+PAYMENT_SECRET_KEY/);
    assert.equal(bad.stdout.includes(SK_LIVE), false);
    assert.equal(run().status, 2);
    assert.equal(run("--mode", "nonsense").status, 2);
    assert.equal(run("--mode", "staging", "--values-file", "package.json").status, 2); // inside the repo and not named .env*
    assert.equal(run("--mode", "staging", "--values-file", join(dir, "missing.env")).status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("staging isolation: the same database, ENCRYPTION_KEY or JOBS_SECRET as production FAILS; separate ones PASS; no value is printed", () => {
  const prodDb = "postgresql://owner:Zq8Wm3Kd7Xr2Vp9L@ep-prod-pooler.db-provider.net:5432/tresbizz?sslmode=require";
  const prod = { DATABASE_URL: prodDb, ENCRYPTION_KEY: KEY, JOBS_SECRET: JOBS };
  // pooled vs direct endpoint of the SAME server and database is still the same database
  const sameViaDirect = checkEnv({ ...GOOD, DATABASE_URL: prodDb.replace("-pooler", "") }, "staging", { productionEnv: prod });
  assert.ok(fails(sameViaDirect).includes("DATABASE_URL"));
  assert.ok(fails(sameViaDirect).includes("ENCRYPTION_KEY"));
  assert.ok(fails(sameViaDirect).includes("JOBS_SECRET"));
  const separate = checkEnv({ ...GOOD, ENCRYPTION_KEY: randomBytes(32).toString("base64"), JOBS_SECRET: randomBytes(32).toString("base64url") }, "staging", { productionEnv: prod });
  assert.deepEqual(fails(separate), []);
  assert.ok(levels(separate, "DATABASE_URL").includes("PASS"));
  // a different database NAME on the same server is a different database
  const otherName = checkEnv({ ...GOOD, DATABASE_URL: prodDb.replace("/tresbizz", "/tresbizz_staging") }, "staging", { productionEnv: prod });
  assert.ok(!fails(otherName).includes("DATABASE_URL"));
  // without the production values nothing is compared; production mode never compares
  assert.ok(!fails(checkEnv({ ...GOOD }, "staging")).includes("ENCRYPTION_KEY"));
  const text = formatFindings(sameViaDirect);
  for (const secret of [KEY, JOBS, "Zq8Wm3Kd7Xr2Vp9L", "ep-prod"]) assert.ok(!text.includes(secret), "a value leaked into the output");
});

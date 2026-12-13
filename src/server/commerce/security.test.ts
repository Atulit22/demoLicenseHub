import assert from "node:assert/strict";
import { test } from "node:test";
import { POST as addCartItem } from "@/app/api/cart/items/route";
import { GET as getCart } from "@/app/api/cart/route";
import { POST as register } from "@/app/api/customers/route";
import { POST as fulfil } from "@/app/api/fulfilment/route";
import { GET as listOrders, POST as createOrderRoute } from "@/app/api/orders/route";
import { POST as startPayment } from "@/app/api/payments/route";
import { POST as webhook } from "@/app/api/payments/webhook/[provider]/route";
import { loadConfig } from "./config";
import { originAllowed, route } from "./http";
import { decryptSecret, encryptSecret, fingerprintSecret, hashPassword, hashToken, maskSecret, newSessionToken, passwordNeedsRehash, safeEqual, verifyPassword } from "./security";
import { scryptSync } from "node:crypto";
import { TEST_KEY } from "./testkit";
import { parseAddCartItem, parseAddress, parseEmail } from "./validation";

const SITE = "https://shop.example.test";
process.env.NEXT_PUBLIC_SITE_URL = SITE;
delete process.env.COMMERCE_ENABLED;

const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`${SITE}${url}`, { method: "POST", headers: { "content-type": "application/json", origin: SITE, ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
const errorOf = async (r: Response) => ((await r.json()) as { error: { code: string; details?: string[] } }).error;

// ---------- input validation ----------

test("cart input: only variantId and quantity are accepted, and a client-sent price is refused by name", () => {
  assert.deepEqual(parseAddCartItem({ variantId: "var-1", quantity: 2 }), { ok: true, value: { variantId: "var-1", quantity: 2 } });
  assert.deepEqual(parseAddCartItem({ variantId: "var-1" }), { ok: true, value: { variantId: "var-1", quantity: 1 } });
  for (const field of ["price", "unitPriceCents", "total", "taxCents", "discount", "currency", "status"]) {
    const r = parseAddCartItem({ variantId: "var-1", quantity: 1, [field]: 1 });
    assert.equal(r.ok, false);
    assert.match((r as { errors: string[] }).errors.join(), new RegExp(`"${field}" is calculated by the server`));
  }
  for (const bad of [null, [], "x", { variantId: "../etc/passwd" }, { variantId: "a b" }, { variantId: "x".repeat(121) }, { variantId: "ok", quantity: 0 }, { variantId: "ok", quantity: "2" }, { variantId: "ok", quantity: 100 }, { variantId: "ok", extra: 1 }]) {
    assert.equal(parseAddCartItem(bad).ok, false, JSON.stringify(bad));
  }
});

test("address and email validation reject malformed, oversized and unknown fields", () => {
  const good = { name: "A B", line1: "1 St", city: "C", countryCode: "XX" };
  assert.equal(parseAddress(good).ok, true);
  assert.equal(parseAddress({ ...good, countryCode: "xx" }).ok, false);
  assert.equal(parseAddress({ ...good, countryCode: "XXX" }).ok, false);
  assert.equal(parseAddress({ ...good, name: " " }).ok, false);
  assert.equal(parseAddress({ ...good, line1: "x".repeat(201) }).ok, false);
  assert.equal(parseAddress({ ...good, isAdmin: true }).ok, false);
  assert.equal(parseAddress("nope").ok, false);
  assert.deepEqual(parseEmail("  Ann@Example.TEST "), { ok: true, value: "ann@example.test" });
  for (const bad of ["", "a@b", "a b@c.d", 5, "x".repeat(250) + "@a.bc"]) assert.equal(parseEmail(bad).ok, false);
});

// ---------- API gates ----------

test("while ordering is closed every commerce endpoint refuses: 503 for public ones, 401 for signed-in and administrator ones", async () => {
  assert.equal((await errorOf(await getCart(new Request(`${SITE}/api/cart`)))).code, "commerce_disabled");
  assert.equal((await errorOf(await addCartItem(post("/api/cart/items", { variantId: "var-1", quantity: 1 })))).code, "commerce_disabled");
  assert.equal((await errorOf(await register(post("/api/customers", { email: "a@b.cd" })))).code, "authentication_required"); // administrator-only until authentication exists
  assert.equal((await errorOf(await listOrders(new Request(`${SITE}/api/orders`)))).code, "authentication_required");
  assert.equal((await createOrderRoute(post("/api/orders", {}))).status, 401);
  assert.equal((await startPayment(post("/api/payments", { orderId: "o1" }))).status, 401);
  assert.equal((await fulfil(post("/api/fulfilment", { orderId: "o1" }))).status, 401); // admin-only
});

test("a client cannot override pricing: submitted prices and totals are rejected with 400 before anything else happens", async () => {
  for (const body of [{ variantId: "var-1", quantity: 1, price: 1 }, { variantId: "var-1", quantity: 1, unitPriceCents: 1 }, { variantId: "var-1", totalCents: 0 }]) {
    const res = await addCartItem(post("/api/cart/items", body));
    assert.equal(res.status, 400);
    assert.match((await errorOf(res)).details!.join(), /calculated by the server/);
  }
});

test("origin and content-type are enforced on state-changing requests", async () => {
  const body = { variantId: "var-1", quantity: 1 };
  assert.equal((await addCartItem(post("/api/cart/items", body, { origin: "https://evil.example.test" }))).status, 403);
  const noOrigin = new Request(`${SITE}/api/cart/items`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  assert.equal((await addCartItem(noOrigin)).status, 403);
  assert.equal((await addCartItem(post("/api/cart/items", body, { "content-type": "text/plain" }))).status, 400);
  assert.equal((await addCartItem(post("/api/cart/items", "{not json"))).status, 400);
  assert.equal((await addCartItem(post("/api/cart/items", JSON.stringify({ variantId: "a".repeat(20_000) })))).status, 400); // oversized
  const get = await addCartItem(new Request(`${SITE}/api/cart/items`, { method: "GET" }));
  assert.equal(get.status, 405);
});

test("origin check needs a configured site URL (fails closed)", () => {
  const req = new Request("https://x.test/", { method: "POST", headers: { origin: "https://x.test" } });
  assert.equal(originAllowed(req, loadConfig({})), false);
  assert.equal(originAllowed(req, loadConfig({ NEXT_PUBLIC_SITE_URL: "https://x.test" })), true);
});

test("webhooks need a configured provider and a valid signature; nothing is trusted before that", async () => {
  const ctx = { params: Promise.resolve({ provider: "stripe" }) };
  const res = await webhook(new Request(`${SITE}/api/payments/webhook/stripe`, { method: "POST", body: "{}" }), ctx);
  assert.equal(res.status, 503);
  assert.equal((await errorOf(res)).code, "payments_not_configured");
});

test("a route that passes every gate still cannot reach the operation unless commerce is truly enabled", async () => {
  // Even with the switch on, config is rejected unless every required setting exists (no payment/tax config here).
  const env = { NEXT_PUBLIC_SITE_URL: SITE, COMMERCE_ENABLED: "true" };
  const handler = route({ method: "POST", auth: "none", parse: parseAddCartItem }, { env });
  assert.equal((await handler(post("/x", { variantId: "v", quantity: 1 }))).status, 503);
  const cfg = loadConfig(env);
  assert.equal(cfg.enabled, false);
  assert.ok(cfg.problems.some((p) => p.includes("PAYMENT_PROVIDER")) && cfg.problems.some((p) => p.includes("TAX_RULES_JSON")));
});

// ---------- configuration ----------

test("commerce is off by default and enabled only when the switch AND every requirement are present", () => {
  assert.equal(loadConfig({}).enabled, false);
  assert.equal(loadConfig({ COMMERCE_ENABLED: "TRUE" }).enabled, false); // exactly "true"
  assert.deepEqual(loadConfig({ COMMERCE_ENABLED: "false" }).problems, []);
  const full = {
    COMMERCE_ENABLED: "true", DATABASE_URL: "postgresql://u:p@h/db", NEXT_PUBLIC_SITE_URL: SITE, PAYMENT_PROVIDER: "stripe", PAYMENT_SECRET_KEY: "s", PAYMENT_WEBHOOK_SECRET: "w",
    ENCRYPTION_KEY: TEST_KEY.toString("base64"), TAX_RULES_JSON: "[]",
  };
  assert.equal(loadConfig(full).enabled, true);
  // A provider name this code cannot run (a typo) keeps ordering closed instead of opening a checkout whose every payment fails.
  assert.equal(loadConfig({ ...full, PAYMENT_PROVIDER: "strpe" }).enabled, false);
  for (const missing of Object.keys(full).filter((k) => k !== "COMMERCE_ENABLED")) {
    const env: Record<string, string> = { ...full };
    delete env[missing];
    assert.equal(loadConfig(env).enabled, false, `${missing} is required`);
  }
  assert.equal(loadConfig({ ...full, ENCRYPTION_KEY: Buffer.alloc(16).toString("base64") }).enabled, false); // wrong key length
});

test("configuration problems name the variable and never contain secret values", () => {
  const cfg = loadConfig({ COMMERCE_ENABLED: "true", PAYMENT_SECRET_KEY: "sk_super_secret_value", ENCRYPTION_KEY: "c2hvcnQ=" });
  assert.ok(cfg.problems.length > 0);
  assert.equal(JSON.stringify(cfg.problems).includes("sk_super_secret_value"), false);
});

// ---------- credentials and secrets at rest ----------

test("passwords are stored only as salted scrypt hashes and verify correctly", async () => {
  const hash = await hashPassword("correct horse battery staple");
  assert.match(hash, /^scrypt\$32768\$8\$3\$/); // raised in phase 5 from 16384/8/1 to OWASP-equivalent cost
  assert.equal(passwordNeedsRehash(hash), false);
  // a hash made with the phase-4 parameters still verifies, and is flagged for upgrade
  const legacySalt = Buffer.alloc(16, 3);
  const legacy = `scrypt$16384$8$1$${legacySalt.toString("base64")}$${scryptSync("correct horse battery staple", legacySalt, 64, { N: 16384, r: 8, p: 1 }).toString("base64")}`;
  assert.equal(await verifyPassword("correct horse battery staple", legacy), true);
  assert.equal(passwordNeedsRehash(legacy), true);
  assert.equal(await verifyPassword("x", "scrypt$2$8$1$AAAA$AAAA"), false); // absurdly weak parameters are refused, not honoured
  assert.equal(hash.includes("correct horse"), false);
  assert.equal(await verifyPassword("correct horse battery staple", hash), true);
  assert.equal(await verifyPassword("wrong password entirely", hash), false);
  assert.notEqual(hash, await hashPassword("correct horse battery staple")); // salted
  assert.equal(await verifyPassword("x", "plaintext-not-a-hash"), false);
  await assert.rejects(hashPassword("short"), RangeError);
});

test("session tokens are random and only their hash is meant to be stored", () => {
  const a = newSessionToken();
  const b = newSessionToken();
  assert.notEqual(a.token, b.token);
  assert.equal(a.hash, hashToken(a.token));
  assert.notEqual(a.hash, a.token);
  assert.equal(safeEqual("abc", "abc"), true);
  assert.equal(safeEqual("abc", "abd"), false);
  assert.equal(safeEqual("abc", "abcd"), false);
});

test("secrets are encrypted with a fresh IV, authenticated, and masked for logs", () => {
  const c1 = encryptSecret("TEST-SECRET", TEST_KEY);
  assert.notEqual(c1, encryptSecret("TEST-SECRET", TEST_KEY));
  assert.equal(decryptSecret(c1, TEST_KEY), "TEST-SECRET");
  assert.throws(() => decryptSecret(c1, Buffer.alloc(32, 9))); // wrong key
  const parts = c1.split(".");
  parts[3] = Buffer.from("tampered").toString("base64url");
  assert.throws(() => decryptSecret(parts.join("."), TEST_KEY)); // tampering is detected
  assert.throws(() => encryptSecret("x", Buffer.alloc(8)), RangeError);
  assert.equal(fingerprintSecret("a", TEST_KEY), fingerprintSecret(" a ", TEST_KEY));
  assert.notEqual(fingerprintSecret("a", TEST_KEY), fingerprintSecret("a", Buffer.alloc(32, 1)));
  assert.equal(maskSecret("ABCD-1234-EFGH"), "AB****GH");
  assert.equal(maskSecret("short"), "****");
});

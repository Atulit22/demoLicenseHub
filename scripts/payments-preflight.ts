// Preflight for the Stripe TEST-mode run (T10) and the PayPal SANDBOX run (T11). Read-only: it never creates an order, a payment, a refund or a
// webhook, never writes a file or the database, and never prints a secret (only variable names and fixed wording).
//
//   npm run payments:preflight                         (reads the process environment, plus .env.local / .env like the app)
//   npm run payments:preflight -- --offline            (checks names, formats and test-only rules; makes NO network call)
//
// What it refuses, on purpose: a Stripe key that is not sk_test_..., a PayPal environment that is not "sandbox", and (when the sandbox
// credentials are supplied) PayPal answering that the credentials belong to a live app. Real money must not move during development.
// What it does with credentials when they ARE present and --offline is not given:
//   Stripe : GET https://api.stripe.com/v1/balance   (authenticates the test key; "livemode" must be false)
//   PayPal : POST https://api-m.sandbox.paypal.com/v1/oauth2/token (client_credentials; authenticates the sandbox app, creates nothing)
// Exit code: 0 = every configured provider is ready, 1 = something is wrong, 3 = nothing to test yet (no credentials supplied).

import { config as loadDotenv } from "dotenv";
import { loadConfig, parsePayPalConfig } from "../src/server/commerce/config.ts";
import { PAYPAL_API } from "../src/server/commerce/providers/paypal.ts";

loadDotenv({ path: ".env.local", quiet: true });
loadDotenv({ quiet: true });

const offline = process.argv.includes("--offline");
const env = process.env as Record<string, string | undefined>;
const has = (k: string) => typeof env[k] === "string" && env[k]!.trim() !== "";
type Level = "PASS" | "FAIL" | "SKIP";
const rows: { level: Level; name: string; msg: string }[] = [];
const add = (level: Level, name: string, msg: string) => rows.push({ level, name, msg });

async function stripe(): Promise<"ready" | "absent" | "bad"> {
  const key = env.PAYMENT_SECRET_KEY?.trim() ?? "";
  const wh = env.PAYMENT_WEBHOOK_SECRET?.trim() ?? "";
  const providers = (env.PAYMENT_PROVIDERS ?? env.PAYMENT_PROVIDER ?? "").split(",").map((p) => p.trim());
  if (!/^sk_test_[A-Za-z0-9]{16,}$/.test(key)) {
    if (!key || key.startsWith("dev_fake")) { add("SKIP", "PAYMENT_SECRET_KEY", "no Stripe test key supplied (empty or the development placeholder): T10 cannot run"); return "absent"; }
    add("FAIL", "PAYMENT_SECRET_KEY", /^(sk|rk)_live_/.test(key) ? "this is a LIVE key: refused, development must not use real money" : "not a Stripe test secret key (sk_test_...)");
    return "bad";
  }
  add("PASS", "PAYMENT_SECRET_KEY", "a Stripe TEST-mode secret key (sk_test_...)");
  if (!/^whsec_[A-Za-z0-9]{16,}$/.test(wh)) { add("FAIL", "PAYMENT_WEBHOOK_SECRET", "must be the signing secret of the webhook endpoint (whsec_...): from `stripe listen` or the Dashboard"); return "bad"; }
  add("PASS", "PAYMENT_WEBHOOK_SECRET", "a Stripe webhook signing secret (whsec_...)");
  if (!providers.includes("stripe")) add("FAIL", "PAYMENT_PROVIDERS", 'must list "stripe" for the Stripe run');
  if (offline) { add("SKIP", "stripe auth", "--offline: Stripe was not contacted"); return providers.includes("stripe") ? "ready" : "bad"; }
  try {
    const res = await fetch("https://api.stripe.com/v1/balance", { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) });
    const body = (await res.json().catch(() => ({}))) as { livemode?: boolean };
    if (res.status !== 200) { add("FAIL", "stripe auth", `Stripe answered ${res.status}: the key was not accepted`); return "bad"; }
    if (body.livemode !== false) { add("FAIL", "stripe auth", "Stripe says this key is LIVE: refused"); return "bad"; }
    add("PASS", "stripe auth", "Stripe accepted the key and reports test mode (livemode=false)");
  } catch { add("FAIL", "stripe auth", "Stripe could not be reached (network)"); return "bad"; }
  return providers.includes("stripe") ? "ready" : "bad";
}

async function paypal(): Promise<"ready" | "absent" | "bad"> {
  const names = ["PAYPAL_CLIENT_ID", "PAYPAL_CLIENT_SECRET", "PAYPAL_WEBHOOK_ID", "PAYPAL_ENVIRONMENT"];
  const missing = names.filter((n) => !has(n));
  if (missing.length === names.length) { add("SKIP", "PAYPAL_*", "no PayPal sandbox credentials supplied: T11 cannot run"); return "absent"; }
  if (missing.length) { add("FAIL", missing.join(", "), "supplied partly: all four are required"); return "bad"; }
  if (env.PAYPAL_ENVIRONMENT?.trim() !== "sandbox") { add("FAIL", "PAYPAL_ENVIRONMENT", 'must be exactly "sandbox" for the development run (live is refused: real money)'); return "bad"; }
  add("PASS", "PAYPAL_ENVIRONMENT", "sandbox");
  const parsed = parsePayPalConfig(env);
  if (!parsed.config) { for (const p of parsed.problems) add("FAIL", "PAYPAL_*", p); return "bad"; }
  add("PASS", "PAYPAL_CLIENT_ID / _SECRET / _WEBHOOK_ID", "present and well-formed");
  const providers = (env.PAYMENT_PROVIDERS ?? "").split(",").map((p) => p.trim());
  if (!providers.includes("paypal")) add("FAIL", "PAYMENT_PROVIDERS", 'must list "paypal" for the PayPal run');
  if (offline) { add("SKIP", "paypal auth", "--offline: PayPal was not contacted"); return providers.includes("paypal") ? "ready" : "bad"; }
  try {
    const basic = Buffer.from(`${parsed.config.clientId}:${parsed.config.clientSecret}`).toString("base64");
    const res = await fetch(`${PAYPAL_API.sandbox}/v1/oauth2/token`, { method: "POST", headers: { authorization: `Basic ${basic}`, "content-type": "application/x-www-form-urlencoded" }, body: "grant_type=client_credentials", signal: AbortSignal.timeout(15_000) });
    if (res.status !== 200) { add("FAIL", "paypal auth", `the PayPal SANDBOX answered ${res.status}: these are not valid sandbox app credentials (a live app's credentials do not work here, which is the intent)`); return "bad"; }
    add("PASS", "paypal auth", "the PayPal sandbox accepted the credentials (an access token was issued; nothing was created)");
  } catch { add("FAIL", "paypal auth", "the PayPal sandbox could not be reached (network)"); return "bad"; }
  return providers.includes("paypal") ? "ready" : "bad";
}

const site = loadConfig(env);
add(site.siteUrl ? "PASS" : "FAIL", "NEXT_PUBLIC_SITE_URL", site.siteUrl ? "set" : "missing: return and webhook addresses cannot be built");
add(has("DATABASE_URL") ? "PASS" : "FAIL", "DATABASE_URL", has("DATABASE_URL") ? "set (use a DISPOSABLE database for these runs, never production)" : "missing");
const s = await stripe();
const p = await paypal();

for (const r of rows) console.log(`${r.level.padEnd(4)}  ${r.name}: ${r.msg}`);
console.log("");
console.log(`T10 Stripe test-mode run : ${s === "ready" ? (offline ? "FORMAT OK (not contacted; run without --offline to authenticate)" : "READY") : s === "absent" ? "NOT READY (no credentials)" : "NOT READY (see FAIL)"}`);
console.log(`T11 PayPal sandbox run   : ${p === "ready" ? (offline ? "FORMAT OK (not contacted; run without --offline to authenticate)" : "READY") : p === "absent" ? "NOT READY (no credentials)" : "NOT READY (see FAIL)"}`);
const anyBad = rows.some((r) => r.level === "FAIL");
process.exit(anyBad ? 1 : s === "absent" && p === "absent" ? 3 : 0);

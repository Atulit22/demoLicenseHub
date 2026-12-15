// PayPal SANDBOX payee check (docs/SANDBOX-RUNBOOK.md, step P1). Answers one question with the real sandbox: does PayPal return
// purchase_units[0].payee.merchant_id on an order, and does it equal PAYPAL_MERCHANT_ID? Only then is the optional payee check in
// providers/paypal.ts proven against PayPal's real payload.
//
//   npm run paypal:payee-check
//
// It creates ONE unapproved sandbox order for 1.00 USD (nobody can pay it; it expires) and reads it back. Refuses PAYPAL_ENVIRONMENT=live.
// Prints only PASS/FAIL wording: never a secret, never the merchant id. Exit: 0 pass, 1 fail, 3 no credentials.

import { randomUUID } from "node:crypto";
import { config as loadDotenv } from "dotenv";
import { parsePayPalConfig } from "../src/server/commerce/config.ts";
import { PAYPAL_API } from "../src/server/commerce/providers/paypal.ts";
import { payeeVerdict } from "./paypalPayee.ts";

loadDotenv({ path: ".env.local", quiet: true });
loadDotenv({ quiet: true });
const env = process.env as Record<string, string | undefined>;
const say = (l: string, m: string) => console.log(`${l.padEnd(4)}  ${m}`);

if (!env.PAYPAL_CLIENT_ID?.trim() && !env.PAYPAL_CLIENT_SECRET?.trim()) {
  say("SKIP", "no PayPal sandbox credentials supplied: nothing to check.");
  process.exit(3);
}
if (env.PAYPAL_ENVIRONMENT?.trim().toLowerCase() !== "sandbox") {
  say("FAIL", "PAYPAL_ENVIRONMENT must be sandbox for this check.");
  process.exit(1);
}
const parsed = parsePayPalConfig(env);
if (!parsed.config) {
  for (const p of parsed.problems) say("FAIL", p);
  process.exit(1);
}
const { clientId, clientSecret, merchantId } = parsed.config;
if (!merchantId) say("INFO", "PAYPAL_MERCHANT_ID is not set: only presence of a payee can be checked.");
try {
  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
  const tokenRes = await fetch(`${PAYPAL_API.sandbox}/v1/oauth2/token`, { method: "POST", headers: { authorization: `Basic ${basic}`, "content-type": "application/x-www-form-urlencoded" }, body: "grant_type=client_credentials", signal: AbortSignal.timeout(20_000) });
  if (tokenRes.status !== 200) { say("FAIL", `sandbox rejected the credentials (HTTP ${tokenRes.status}).`); process.exit(1); }
  const token = ((await tokenRes.json()) as { access_token?: string }).access_token;
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const created = await fetch(`${PAYPAL_API.sandbox}/v2/checkout/orders`, { method: "POST", headers: { ...headers, "PayPal-Request-Id": `payee-check-${randomUUID()}` }, body: JSON.stringify({ intent: "CAPTURE", purchase_units: [{ reference_id: "payee-check", amount: { currency_code: "USD", value: "1.00" } }] }), signal: AbortSignal.timeout(20_000) });
  const id = ((await created.json().catch(() => ({}))) as { id?: string }).id;
  if (created.status >= 300 || !id) { say("FAIL", `the sandbox did not create the test order (HTTP ${created.status}).`); process.exit(1); }
  const read = await fetch(`${PAYPAL_API.sandbox}/v2/checkout/orders/${encodeURIComponent(id)}`, { headers, signal: AbortSignal.timeout(20_000) });
  const v = payeeVerdict(await read.json().catch(() => null), merchantId);
  say(v.present ? "PASS" : "FAIL", v.present ? "PayPal's order read includes purchase_units[0].payee.merchant_id." : "PayPal's order read has NO payee.merchant_id: the payee check cannot be proven; do not rely on it until understood.");
  if (v.present && merchantId) say(v.matches ? "PASS" : "FAIL", v.matches ? "payee.merchant_id equals PAYPAL_MERCHANT_ID." : "payee.merchant_id does NOT equal PAYPAL_MERCHANT_ID: fix the setting (Business > Account settings > Business information), or the app would refuse every order.");
  process.exit(v.present && v.matches !== false ? 0 : 1);
} catch {
  say("FAIL", "the PayPal sandbox could not be reached (network).");
  process.exit(1);
}

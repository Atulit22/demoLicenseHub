// The launch-readiness list says what is missing before ordering can be opened. It only looks at what is present: it never supplies a value,
// never echoes a secret, and never decides anything on its own.

import assert from "node:assert/strict";
import { test } from "node:test";
import { describeConfig } from "./config";
import { launchReadiness, type ReadinessInput } from "./readiness";

const KEY = Buffer.alloc(32, 5).toString("base64");
const FULL_ENV = {
  NODE_ENV: "production", COMMERCE_ENABLED: "true", NEXT_PUBLIC_SITE_URL: "https://shop.example.test", DATABASE_URL: "postgresql://u:SECRETPASS@h/db",
  PAYMENT_PROVIDER: "stripe", PAYMENT_SECRET_KEY: "sk_live_SECRETVALUE", PAYMENT_WEBHOOK_SECRET: "whsec_SECRETVALUE", ENCRYPTION_KEY: KEY, TAX_RULES_JSON: "[]",
  SMTP_URL: "smtps://mailer:SMTPPASS@smtp.example.test:465", MAIL_FROM: "Shop <no-reply@example.test>", OPS_ALERT_EMAIL: "ops@example.test", JOBS_SECRET: "j".repeat(40),
};
const input = (env: Record<string, string | undefined>, over: Partial<Omit<ReadinessInput, "config">> = {}): ReadinessInput => ({ config: describeConfig(env, true), sellerMissing: [], legalApproved: true, schedulerConfigured: Boolean(env.JOBS_SECRET && env.JOBS_SECRET.length >= 32), ...over });
const byId = (r: ReturnType<typeof launchReadiness>, id: string) => r.items.find((x) => x.id === id)!;

test("a fully configured deployment has every required check ready", () => {
  const r = launchReadiness(input(FULL_ENV));
  assert.equal(r.requiredReady, true, JSON.stringify(r.items.filter((x) => x.state !== "ready")));
  assert.equal(r.requiredOpen, 0);
});

test("an empty deployment is missing everything that matters and says where each thing is set", () => {
  const r = launchReadiness(input({ NODE_ENV: "production" }, { sellerMissing: ["legal name", "address", "support email"], legalApproved: false }));
  assert.equal(r.requiredReady, false);
  for (const id of ["database", "site_url", "payment_provider", "payment_webhook", "encryption", "tax_rules", "seller_details", "legal_texts", "email", "scheduler"]) {
    assert.notEqual(byId(r, id).state, "ready", id);
    assert.ok(byId(r, id).where.length > 0, `${id} says where to fix it`);
  }
  assert.match(byId(r, "seller_details").detail, /legal name, address, support email/);
  assert.match(byId(r, "legal_texts").detail, /placeholders/);
  assert.equal(r.requiredOpen, r.items.filter((x) => x.required).length, "every required check is open");
});

test("test keys, the development fake and a non-HTTPS site are 'check', not ready: fine for a rehearsal, not for real money", () => {
  const test = launchReadiness(input({ ...FULL_ENV, PAYMENT_SECRET_KEY: "sk_test_SECRETVALUE" }));
  assert.equal(byId(test, "payment_provider").state, "attention");
  assert.match(byId(test, "payment_provider").detail, /TEST mode/);
  assert.equal(test.requiredReady, false);
  const fake = launchReadiness(input({ ...FULL_ENV, NODE_ENV: "development", PAYMENT_PROVIDER: "fake" }));
  assert.equal(byId(fake, "payment_provider").state, "attention");
  const http = launchReadiness(input({ ...FULL_ENV, NODE_ENV: "development", NEXT_PUBLIC_SITE_URL: "http://localhost:3000" }));
  assert.equal(byId(http, "site_url").state, "attention");
});

test("an operator alert address is advice: without it nothing is required to be open, but the list says nobody is emailed", () => {
  const { OPS_ALERT_EMAIL: _unused, ...env } = FULL_ENV; // eslint-disable-line @typescript-eslint/no-unused-vars
  const r = launchReadiness(input(env));
  assert.equal(byId(r, "operator_alerts").state, "attention");
  assert.equal(byId(r, "operator_alerts").required, false);
  assert.equal(r.requiredReady, true);
  assert.match(byId(r, "operator_alerts").detail, /Exceptions/);
  assert.equal(byId(launchReadiness(input({ ...FULL_ENV, OPS_ALERT_EMAIL: "not-an-address" })), "operator_alerts").state, "attention");
});

test("a scheduler secret that is too short, an invalid encryption key and a bad tax list are each reported", () => {
  const r = launchReadiness(input({ ...FULL_ENV, JOBS_SECRET: "short", ENCRYPTION_KEY: "AAAA", TAX_RULES_JSON: "{not json" }));
  assert.equal(byId(r, "scheduler").state, "missing");
  assert.match(byId(r, "encryption").detail, /not 32 bytes/);
  assert.match(byId(r, "tax_rules").detail, /not a valid list/);
});

test("the list never contains a secret or a credential value, only states and where to set them", () => {
  const text = JSON.stringify(launchReadiness(input(FULL_ENV)));
  for (const secret of ["SECRETPASS", "SECRETVALUE", "SMTPPASS", "j".repeat(40), KEY, "postgresql://", "smtps://"]) assert.ok(!text.includes(secret), secret);
  const cfg = JSON.stringify(launchReadiness(input({ ...FULL_ENV, PAYMENT_SECRET_KEY: "sk_test_SECRETVALUE" })));
  assert.ok(!cfg.includes("SECRETVALUE"));
});

test("the tax check does not claim the rates are right: it says the owner or an accountant must confirm them", () => {
  assert.match(byId(launchReadiness(input(FULL_ENV)), "tax_rules").detail, /cannot tell whether the rates are right/);
});

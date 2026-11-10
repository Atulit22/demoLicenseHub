// Pure parts of the provider-case feature (no database, no network): the alert-recipient setting, the operator email, and the event guard.
// The behaviour with real PostgreSQL is in src/server/services/providerCases.integration.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig, MAX_OPS_ALERT_EMAILS, parseOpsAlertEmails } from "../commerce/config";
import { isActivityEvent } from "../commerce/payment";
import { providerCaseAlertEmail, type ProviderCaseAlert } from "../mail/templates";

test("OPS_ALERT_EMAIL: addresses are trimmed, lower-cased and de-duplicated; anything else is refused and reported; the count is capped", () => {
  assert.deepEqual(parseOpsAlertEmails(undefined), { emails: [], invalid: false });
  assert.deepEqual(parseOpsAlertEmails("  "), { emails: [], invalid: false });
  assert.deepEqual(parseOpsAlertEmails(" Ops@Example.test ,ops@example.test, b@example.test"), { emails: ["ops@example.test", "b@example.test"], invalid: false });
  assert.deepEqual(parseOpsAlertEmails("ops@example.test, nonsense, a b@example.test, <x@example.test>"), { emails: ["ops@example.test"], invalid: true });
  const many = Array.from({ length: MAX_OPS_ALERT_EMAILS + 2 }, (_, i) => `o${i}@example.test`).join(",");
  const capped = parseOpsAlertEmails(many);
  assert.equal(capped.emails.length, MAX_OPS_ALERT_EMAILS);
  assert.equal(capped.invalid, true, "the extra addresses are reported, not silently dropped");
  assert.deepEqual(loadConfig({ OPS_ALERT_EMAIL: "ops@example.test" }).opsAlertEmails, ["ops@example.test"]);
  assert.equal(loadConfig({}).opsAlertEmailsInvalid, false);
});

const alert: ProviderCaseAlert = { kind: "dispute", classification: "dispute", providerObjectId: "du_1", providerStatus: "needs_response", amountCents: 12_500, currency: "EUR", dueBy: new Date("2030-02-01T09:00:00Z"), orderNumber: "LH-1", holdsPayment: true, change: "new" };

test("the operator email states what exists and what was NOT done, carries the deadline, and contains nothing about the customer", () => {
  const m = providerCaseAlertEmail(alert, "https://shop.example.test");
  assert.match(m.subject, /dispute needs review \(order LH-1\)/);
  assert.match(m.text, /du_1/);
  assert.match(m.text, /EUR 125\.00/);
  assert.match(m.text, /2030-02-01/);
  assert.match(m.text, /will not create or send any refund/);
  assert.match(m.text, /No licence, order or refund record has been changed/);
  assert.match(m.text, /not a sign that anyone has acted/);
  assert.match(m.text, /https:\/\/shop\.example\.test\/admin\/exceptions/);
  assert.doesNotMatch(m.text, /@/, "no email address of anyone");
  assert.doesNotMatch(m.html, /<script/i);
});

test("update, reopened and unresolved wordings differ and never claim anything was fixed", () => {
  assert.match(providerCaseAlertEmail({ ...alert, change: "update", providerStatus: "lost" }, null).subject, /^Update: /);
  assert.match(providerCaseAlertEmail({ ...alert, change: "reopened" }, null).text, /case you had resolved has changed/);
  const unresolved = providerCaseAlertEmail({ ...alert, kind: "refund", classification: "unresolved_refund", orderNumber: null, holdsPayment: false, dueBy: null }, null);
  assert.match(unresolved.text, /cannot yet be told apart/);
  assert.match(unresolved.text, /could not be tied to one LicenseHub payment/);
  assert.match(unresolved.text, /no refund hold was placed/);
  const external = providerCaseAlertEmail({ ...alert, kind: "refund", classification: "external_refund" }, null);
  assert.match(external.text, /refund made outside LicenseHub/);
  for (const m of [unresolved, external]) assert.doesNotMatch(m.text, /\b(has been|was) (refunded|fixed|resolved)\b/i);
});

test("isActivityEvent tells the notices from LicenseHub's own events", () => {
  assert.equal(isActivityEvent({ id: "e", type: "refund.activity", objectId: "re_1", livemode: null, providerEventType: "refund.created" }), true);
  assert.equal(isActivityEvent({ id: "e", type: "dispute.activity", objectId: "du_1", livemode: false, providerEventType: "charge.dispute.created" }), true);
  assert.equal(isActivityEvent({ id: "e", type: "refund.succeeded", providerPaymentId: "cs", amountCents: 1, currency: "EUR" }), false);
  assert.equal(isActivityEvent({ id: "e", type: "payment.paid", providerPaymentId: "cs", amountCents: 1, currency: "EUR" }), false);
});

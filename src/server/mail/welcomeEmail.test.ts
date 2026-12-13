// The team's welcome email is its own stage: it welcomes the customer, never says the licence is ready, and never carries a key.

import assert from "node:assert/strict";
import { test } from "node:test";
import { licenceReadyEmail, paymentReceivedEmail, welcomeEmail } from "./templates";

const order = { orderNumber: "TB-1001", totalCents: 4999, currency: "EUR" };

test("the welcome email names the order and tells the customer a separate licence email will follow", () => {
  const m = welcomeEmail(order, "https://shop.example.test");
  assert.ok(m.subject.includes("TB-1001") && m.subject.includes("Tresbizz"));
  assert.ok(m.text.includes("EUR 49.99"));
  assert.ok(m.text.includes("https://shop.example.test/account/orders"));
  assert.ok(/separate email/i.test(m.text));
});

test("the welcome email never claims the licence is ready and never contains a key", () => {
  const m = welcomeEmail(order, null);
  assert.equal(/licen[cs]e (is|has been) (ready|assigned|delivered)/i.test(m.subject + m.text), false);
  assert.equal(/[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}/.test(m.text + m.html), false);
});

test("the three order emails are distinct messages, so one stage can never stand in for another", () => {
  const subjects = [paymentReceivedEmail(order, null).subject, welcomeEmail(order, null).subject, licenceReadyEmail(order, null).subject];
  assert.equal(new Set(subjects).size, 3);
});

test("customer-supplied text cannot inject markup into the welcome email", () => {
  const m = welcomeEmail({ ...order, orderNumber: "<script>x</script>" }, null);
  assert.equal(m.html.includes("<script>"), false);
});

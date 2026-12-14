import assert from "node:assert/strict";
import { test } from "node:test";
import { orderConfirmationEmail, teamOrderEmail, type OrderEmailDetails } from "./templates";

const BASE: OrderEmailDetails = {
  orderId: "cmorder0000000000000001", orderNumber: "TB-2030-000042", totalCents: 33_075, currency: "USD", placedAt: new Date("2030-01-15T10:00:00.000Z"),
  customerName: "Aisha Buyer", customerEmail: "buyer@example.test",
  lines: [
    { name: "Windows 11 Professional", variantLabel: "Digital License", quantity: 2, unitPriceCents: 4_800, netCents: 9_600 },
    { name: "SQL Server Standard 2022", variantLabel: null, quantity: 1, unitPriceCents: 21_900, netCents: 21_900 },
  ],
  subtotalCents: 31_500, discountCents: 0, taxCents: 1_575, paymentStatus: "paid", paymentProvider: "stripe", paymentReference: "pi_123", invoiceNumber: "INV-2030-0007",
  customerNote: "Deliver to accounts@buyer.example",
  customerPhone: "+971 50 123 4567",
  billing: { name: "Aisha Buyer", company: "Buyer LLC", line1: "1 Marina Walk", line2: null, city: "Dubai", region: null, postalCode: null, countryCode: "AE", vatId: "100123456700003" },
  invoiceUrl: "https://shop.example.test/api/invoices/token.123.sig",
};

test("the team email carries everything needed to fulfil the order without the admin panel", () => {
  const m = teamOrderEmail(BASE, "https://shop.example.test");
  for (const needle of [
    "cmorder0000000000000001", "TB-2030-000042", "2030-01-15 10:00:00", // order id, number, date
    "Aisha Buyer", "buyer@example.test", "+971 50 123 4567", "United Arab Emirates (AE)", // customer, phone, country
    "Windows 11 Professional (Digital License) x 2", "SQL Server Standard 2022 x 1", "@ USD 48.00", "@ USD 219.00", // products, quantities, unit prices
    "Subtotal (excl. VAT): USD 315.00", "VAT: USD 15.75", "Total: USD 330.75", "Currency: USD", // subtotal, tax, total, currency
    "Payment status: paid (stripe, pi_123)", "Deliver to accounts@buyer.example", // payment provider and status, notes
    "Buyer LLC", "1 Marina Walk, Dubai", "100123456700003",
  ]) assert.ok(m.text.includes(needle), `team email should contain: ${needle}`);
  assert.match(m.subject, /TB-2030-000042/);
  assert.match(m.subject, /awaiting manual fulfilment/i);
});

test("the team email never contains a licence key and says the licence is delivered by hand", () => {
  const m = teamOrderEmail(BASE, null);
  assert.doesNotMatch(m.text + m.html, /[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}/);
  assert.match(m.text, /obtain the licence and send it to the customer/i);
});

test("missing optional facts read as '(not given)' rather than breaking the email", () => {
  const m = teamOrderEmail({ ...BASE, customerPhone: null, billing: null, customerNote: null, customerName: null }, null);
  assert.match(m.text, /Phone: \(not given\)/);
  assert.match(m.text, /Name: \(not given\)/);
  assert.match(m.text, /Customer requirements \/ notes:\n\(none\)/);
});

test("customer-typed text is escaped in the HTML part", () => {
  const m = teamOrderEmail({ ...BASE, customerNote: "<img src=x onerror=alert(1)>", customerName: "<b>Eve</b>" }, null);
  assert.doesNotMatch(m.html, /<img src=x|<b>Eve<\/b>/);
  assert.match(m.html, /&lt;img src=x/);
});

test("the customer confirmation has the secure invoice link, says the team delivers the key by email, and has no key", () => {
  const m = orderConfirmationEmail(BASE, "https://shop.example.test");
  assert.ok(m.text.includes("https://shop.example.test/api/invoices/token.123.sig"));
  assert.match(m.text, /INV-2030-0007/);
  assert.match(m.text, /our team checks each order and then sends your licence key by email/i);
  assert.match(m.text, /Your licence is not in this message/i);
  assert.ok(m.text.includes("Payment: Paid by stripe"));
  assert.doesNotMatch(m.text + m.html, /[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}/);
  assert.doesNotMatch(m.text, /Customer requirements|Phone:/, "the team's template is not the customer's");
});

test("without a secure link the confirmation falls back to the account page", () => {
  const m = orderConfirmationEmail({ ...BASE, invoiceUrl: null }, "https://shop.example.test");
  assert.match(m.text, /download the PDF from your account: https:\/\/shop\.example\.test\/account\/orders/);
});

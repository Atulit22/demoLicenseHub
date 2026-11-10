import assert from "node:assert/strict";
import { test } from "node:test";
import { sellerFooter } from "../server/mail/templates";
import { publicSellerDetails, sellerLines } from "./sellerDetails";

const SETTINGS = {
  legalName: "Example Trading Ltd",
  tradingName: "LicenseHub",
  address: "1 High Street\nSometown\nAB1 2CD",
  registrationNo: "01234567",
  vatId: "GB123456789",
  supportEmail: "support@example.test",
  supportPhone: "+44 20 0000 0000",
  // internal settings that must never reach a customer
  invoicePrefix: "INV",
  invoiceFooter: "internal",
  lowStockThreshold: 3,
};

test("the public seller details are the admin settings, without any internal field", () => {
  const s = publicSellerDetails(SETTINGS);
  assert.deepEqual(Object.keys(s).sort(), ["address", "legalName", "registrationNo", "supportEmail", "supportPhone", "tradingName", "vatId"]);
  assert.equal(s.legalName, "Example Trading Ltd");
  assert.equal(s.vatId, "GB123456789");
});

test("blank or missing settings are left out; nothing is invented", () => {
  const s = publicSellerDetails({ legalName: "   ", address: "", vatId: null });
  assert.deepEqual(sellerLines(s, { contact: true }), []);
  assert.deepEqual(publicSellerDetails(null), { legalName: null, tradingName: null, address: null, registrationNo: null, vatId: null, supportEmail: null, supportPhone: null });
});

test("seller lines put the address on one line and add contact details only when asked", () => {
  const s = publicSellerDetails(SETTINGS);
  assert.deepEqual(sellerLines(s, { contact: false }), ["Example Trading Ltd", "1 High Street, Sometown, AB1 2CD", "Registration no. 01234567", "VAT ID GB123456789"]);
  assert.deepEqual(sellerLines(s, { contact: true }).slice(-2), ["Support: support@example.test", "Phone: +44 20 0000 0000"]);
});

test("the email footer is empty with no details, and escapes HTML when there are some", () => {
  assert.deepEqual(sellerFooter(publicSellerDetails(null)), { text: "", html: "" });
  const f = sellerFooter(publicSellerDetails({ legalName: "A <b>& Co</b>" }));
  assert.equal(f.text, "\n--\nA <b>& Co</b>\n");
  assert.match(f.html, /A &lt;b&gt;&amp; Co&lt;\/b&gt;/);
  assert.doesNotMatch(f.html, /<b>/);
});

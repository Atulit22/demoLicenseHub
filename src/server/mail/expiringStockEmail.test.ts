import assert from "node:assert/strict";
import { test } from "node:test";
import { expiringStockAlertEmail } from "./templates";

const ROW = { name: "Office 2024", variantLabel: "1 device", sku: "OFF-24", expiring: 3, expired: 0, earliestExpiresAt: new Date("2030-02-01T08:30:00.000Z"), sellableBeyond: 12 };

test("the alert names the product, the counts, the recorded date in UTC and the remaining stock, and links to the inventory", () => {
  const m = expiringStockAlertEmail([ROW], "https://shop.example.test/", 30);
  assert.match(m.subject, /nearing expiry: 1 product$/);
  assert.match(m.text, /Office 2024 \(1 device\) \[OFF-24\]: 3 unsold keys expire within 30 days\./);
  assert.match(m.text, /Earliest recorded expiry 2030-02-01 08:30 UTC\./);
  assert.match(m.text, /12 other unsold keys remain sellable beyond that\./);
  assert.match(m.text, /https:\/\/shop\.example\.test\/admin\/inventory/);
  assert.match(m.text, /none is estimated/i, "it says dates are recorded ones");
});

test("expired keys, a product about to run out, singular wording and the 25-product cap", () => {
  const m = expiringStockAlertEmail([{ ...ROW, expiring: 1, expired: 2, sellableBeyond: 0 }], null, 14);
  assert.match(m.text, /1 unsold key expire within 14 days; 2 unsold keys have already expired and cannot be sold\./);
  assert.match(m.text, /NO other unsold keys remain: the product will run out\./);
  assert.match(m.text, /\/admin\/inventory/, "a relative link when no site URL is configured");
  const many = expiringStockAlertEmail(Array.from({ length: 30 }, (_, i) => ({ ...ROW, name: `P${i}` })), null, 30);
  assert.match(many.text, /\.\.\.and 5 more\./);
  assert.ok(!many.text.includes("P25"), "only the first 25 are listed");
  assert.match(many.subject, /30 products/);
});

test("it carries no key, ciphertext, fingerprint, customer or order detail: the message is built from product facts only", () => {
  const m = expiringStockAlertEmail([ROW], "https://shop.example.test", 30);
  const everything = `${m.subject}\n${m.text}\n${m.html}`;
  for (const forbidden of [/ciphertext/i, /fingerprint/i, /licen[cs]e key:/i, /@/, /order\s+LH-/i, /customer/i]) assert.ok(!forbidden.test(everything), String(forbidden));
});

test("HTML-significant characters in a product name are escaped in the HTML body", () => {
  const m = expiringStockAlertEmail([{ ...ROW, name: "<b>Bold</b> & \"Co\"" }], null, 30);
  assert.ok(!m.html.includes("<b>Bold</b>"));
  assert.ok(m.html.includes("&lt;b&gt;Bold&lt;/b&gt; &amp; &quot;Co&quot;"));
});

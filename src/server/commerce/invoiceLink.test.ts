import assert from "node:assert/strict";
import { test } from "node:test";
import { INVOICE_LINK_TTL_MS, invoiceLinkKey, invoiceLinkUrl, signInvoiceToken, verifyInvoiceToken } from "./invoiceLink";

const KEY = Buffer.alloc(32, 7);
const OTHER = Buffer.alloc(32, 9);
const NOW = new Date("2030-01-15T10:00:00.000Z");
const ORDER = "cmabc123def456ghi789jkl0";

test("a signed link verifies and names exactly the order it was made for", () => {
  const token = signInvoiceToken(ORDER, NOW, KEY);
  assert.equal(verifyInvoiceToken(token, NOW, KEY), ORDER);
  assert.equal(verifyInvoiceToken(token, new Date(NOW.getTime() + INVOICE_LINK_TTL_MS - 5_000), KEY), ORDER, "still valid just before it expires");
});

test("it expires after the lifetime", () => {
  const token = signInvoiceToken(ORDER, NOW, KEY);
  assert.equal(verifyInvoiceToken(token, new Date(NOW.getTime() + INVOICE_LINK_TTL_MS + 5_000), KEY), null);
});

test("any change to the order id, the expiry or the signature is refused; so is another key", () => {
  const [id, exp, sig] = signInvoiceToken(ORDER, NOW, KEY).split(".");
  assert.equal(verifyInvoiceToken(`${"cmzzz123def456ghi789jkl0"}.${exp}.${sig}`, NOW, KEY), null, "another order id");
  assert.equal(verifyInvoiceToken(`${id}.${Number(exp) + 86_400}.${sig}`, NOW, KEY), null, "a later expiry");
  assert.equal(verifyInvoiceToken(`${id}.${exp}.${sig.slice(0, -1)}${sig.endsWith("A") ? "B" : "A"}`, NOW, KEY), null, "a changed signature");
  assert.equal(verifyInvoiceToken(`${id}.${exp}.`, NOW, KEY), null, "no signature");
  assert.equal(verifyInvoiceToken(signInvoiceToken(ORDER, NOW, KEY), NOW, OTHER), null, "a different key");
});

test("malformed input is refused without throwing", () => {
  for (const bad of [undefined, null, 5, "", "a.b", "a.b.c.d", "../etc/passwd", "x".repeat(500), `${ORDER}.abc.sig`, `${ORDER}.${"9".repeat(30)}.sig`, `UPPER.${"1".repeat(10)}.sig`]) assert.equal(verifyInvoiceToken(bad, NOW, KEY), null, String(bad).slice(0, 30));
});

test("the key comes from ENCRYPTION_KEY and only when it is 32 bytes; without a key or a site address there is no link", () => {
  assert.equal(invoiceLinkKey({}), null);
  assert.equal(invoiceLinkKey({ ENCRYPTION_KEY: Buffer.alloc(16).toString("base64") }), null);
  assert.equal(invoiceLinkKey({ ENCRYPTION_KEY: KEY.toString("base64") })?.equals(KEY), true);
  assert.equal(invoiceLinkUrl("https://shop.example.test", ORDER, NOW, null), null);
  assert.equal(invoiceLinkUrl(null, ORDER, NOW, KEY), null);
  const url = invoiceLinkUrl("https://shop.example.test/", ORDER, NOW, KEY)!;
  assert.match(url, /^https:\/\/shop\.example\.test\/api\/invoices\/[A-Za-z0-9._-]+$/, "one slash, a plain path");
  assert.equal(verifyInvoiceToken(url.split("/api/invoices/")[1], NOW, KEY), ORDER);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { parseProductPath } from "./productPath";

test("a product page path yields its slug, with percent-escapes decoded once", () => {
  assert.deepEqual(parseProductPath("/products/windows-11-pro"), { kind: "slug", slug: "windows-11-pro" });
  assert.deepEqual(parseProductPath("/products/a%20b"), { kind: "slug", slug: "a b" });
  assert.deepEqual(parseProductPath("/products/caf%C3%A9"), { kind: "slug", slug: "café" });
  assert.deepEqual(parseProductPath("/products/%2e%2e"), { kind: "slug", slug: ".." }, "decoded, never interpreted as a path");
  assert.deepEqual(parseProductPath("/products/a%252Fb"), { kind: "slug", slug: "a%2Fb" }, "decoded once only");
});

test("an escape that is not valid UTF-8 is malformed, not a slug", () => {
  for (const p of ["/products/%E0%A4%A", "/products/%", "/products/%ZZ", "/products/%C3"]) assert.deepEqual(parseProductPath(p), { kind: "malformed" }, p);
});

test("only exactly /products/<one segment> is a product page: the listing, deeper paths, other areas and look-alikes are left alone", () => {
  for (const p of ["/products", "/products/", "/products/a/b", "/products/a/", "/product/a", "/admin/products/a", "/productsx/a", "/", "/categories/a", "/api/products/a"]) assert.deepEqual(parseProductPath(p), { kind: "none" }, p);
});

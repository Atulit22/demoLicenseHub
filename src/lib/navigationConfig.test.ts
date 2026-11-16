import assert from "node:assert/strict";
import { test } from "node:test";
import { PRIMARY_NAVIGATION } from "./navigation.config";
import { isInternalPath, parseNavigationConfig } from "./navigationConfig";

const menu = (over: object = {}) => ({ slug: "tools", label: "Tools", categoryLinks: [], sections: [{ items: [{ label: "A tool", slug: "a-tool" }] }], viewAll: "/products?q=tools", ...over });

test("the built-in menus are themselves valid (so Edit starts from something that saves)", () => {
  const r = parseNavigationConfig(JSON.parse(JSON.stringify(PRIMARY_NAVIGATION)));
  assert.equal(r.ok, true, r.ok ? "" : r.errors.join("; "));
});

test("links must stay on this site", () => {
  for (const good of ["/", "/products?category=windows", "/publishers/adobe"]) assert.equal(isInternalPath(good), true, good);
  for (const bad of ["//evil.example", "/" + String.fromCharCode(92) + "evil.example", "https://evil.example", "javascript:alert(1)", "products", "", "/a\nb", "/<script>", "/".padEnd(400, "a")]) assert.equal(isInternalPath(bad), false, bad);
  assert.equal(parseNavigationConfig([menu({ viewAll: "https://evil.example" })]).ok, false);
  assert.equal(parseNavigationConfig([menu({ sections: [{ items: [{ label: "X", href: "//evil.example" }] }] })]).ok, false);
});

test("structure and limits are enforced, unknown settings are refused by name", () => {
  assert.equal(parseNavigationConfig([menu()]).ok, true);
  assert.equal(parseNavigationConfig([]).ok, false);
  assert.equal(parseNavigationConfig("nope").ok, false);
  assert.equal(parseNavigationConfig([menu(), menu()]).ok, false, "a duplicate slug");
  assert.equal(parseNavigationConfig([menu({ slug: "Bad Slug" })]).ok, false);
  assert.equal(parseNavigationConfig([menu({ price: 1 })]).ok, false, "no price field exists on a menu");
  assert.equal(parseNavigationConfig([menu({ sections: [{ items: [{ label: "X", price: 5 }] }] })]).ok, false);
  assert.equal(parseNavigationConfig([menu({ sections: [{ items: Array.from({ length: 15 }, (_, i) => ({ label: `P${i}` })) }] })]).ok, false);
  assert.equal(parseNavigationConfig([menu({ label: "a" + String.fromCharCode(7) + "b" })]).ok, false);
  assert.equal(parseNavigationConfig(Array.from({ length: 13 }, (_, i) => menu({ slug: `m${i}` }))).ok, false);
  const r = parseNavigationConfig([menu({ promo: { slug: "a-tool" } })]);
  assert.equal(r.ok && r.value[0].promo?.slug, "a-tool");
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { SHELF_TABS } from "./shelfTabs";

test("the shelf has the eight storefront tabs, in order", () => {
  assert.deepEqual(SHELF_TABS.map((t) => t.label), ["New Arrivals", "Best Sellers", "Operating Systems", "Microsoft Office", "Autodesk", "Antivirus", "Utility", "Server"]);
});

test("tab ids are unique", () => {
  assert.equal(new Set(SHELF_TABS.map((t) => t.id)).size, SHELF_TABS.length);
});

test("every taxonomy tab names at least one real matcher, so none can match the whole catalogue", () => {
  for (const t of SHELF_TABS.filter((t) => t.spec.any)) {
    assert.ok(t.spec.any!.length > 0, t.id);
    for (const m of t.spec.any!) assert.ok(m.category || m.subcategory || m.publisher, t.id);
  }
});

test("ranking tabs rely on data, not on a category", () => {
  const byId = Object.fromEntries(SHELF_TABS.map((t) => [t.id, t.spec]));
  assert.deepEqual(byId["new-arrivals"], { order: "newest" });
  assert.equal(byId["best-sellers"].bestSeller, true);
});

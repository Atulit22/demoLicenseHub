// Tests for the variant picker model. The variants are SYNTHETIC test data.

import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPicker } from "@/lib/variantPicker";
import type { VariantSummary } from "@/types/catalogue";

function v(id: string, o: Partial<VariantSummary> = {}): VariantSummary {
  return {
    id, slug: `slug-${id}`, sku: `SKU-${id}`, name: `Product ${id}`, variantLabel: null, licenceType: "subscription", termMonths: 12,
    devices: 1, users: 1, region: "EU", platforms: [], priceCents: 1000, listPriceCents: null, availability: "in-stock", ...o,
  };
}

const grid = [
  v("a", { devices: 1, termMonths: 12, priceCents: 1000 }),
  v("b", { devices: 3, termMonths: 12, priceCents: 2500 }),
  v("c", { devices: 1, termMonths: 24, priceCents: 1800 }),
  v("d", { devices: 3, termMonths: 24, priceCents: 4000 }),
];

test("a single product has no picker", () => {
  assert.deepEqual(buildPicker(grid[0], [grid[0]]), []);
  assert.deepEqual(buildPicker(grid[0], []), []);
});

test("only the dimensions that actually differ are offered, in a fixed order", () => {
  const groups = buildPicker(grid[0], grid);
  assert.deepEqual(groups.map((g) => g.key), ["term", "devices"]); // licence type, region, users are identical, so absent
  assert.deepEqual(groups[0].options.map((o) => o.label), ["1 year", "2 years"]);
  assert.deepEqual(groups[1].options.map((o) => o.label), ["1 device", "3 devices"]);
});

test("the current variant is selected and every option targets a real variant", () => {
  const groups = buildPicker(grid[0], grid);
  assert.deepEqual(groups.map((g) => g.options.find((o) => o.selected)?.target.id), ["a", "a"]);
  const ids = new Set(grid.map((g) => g.id));
  assert.ok(groups.flatMap((g) => g.options).every((o) => ids.has(o.target.id)));
});

test("choosing a value keeps the other chosen values when that variant exists", () => {
  const fromB = buildPicker(grid[1], grid); // 3 devices, 1 year
  assert.equal(fromB[0].options.find((o) => o.label === "2 years")!.target.id, "d"); // 3 devices, 2 years
  assert.equal(fromB[1].options.find((o) => o.label === "1 device")!.target.id, "a"); // 1 device, 1 year
});

test("when the exact combination does not exist the closest one is chosen, cheapest first", () => {
  const sparse = [grid[0], grid[1], grid[2]]; // no 3 devices / 2 years
  const fromC = buildPicker(sparse[2], sparse); // 1 device, 2 years
  const toThree = fromC[1].options.find((o) => o.label === "3 devices")!;
  assert.equal(toThree.target.id, "b"); // 3 devices exists only as 1 year
});

test("numeric dimensions sort numerically and unknown values come last", () => {
  const fam = [v("x", { devices: 10 }), v("y", { devices: 2 }), v("z", { devices: null }), v("w", { devices: "unlimited" })];
  const devices = buildPicker(fam[0], fam).find((g) => g.key === "devices")!;
  assert.deepEqual(devices.options.map((o) => o.label), ["2 devices", "10 devices", "Unlimited", "Not specified"]);
});

test("licence type, region and platform appear when they differ", () => {
  const fam = [
    v("p", { licenceType: "perpetual", termMonths: null, region: "EU", platforms: ["Windows"] }),
    v("q", { licenceType: "subscription", termMonths: 12, region: "UK", platforms: ["macOS"] }),
  ];
  const keys = buildPicker(fam[0], fam).map((g) => g.key);
  assert.deepEqual(keys, ["licenceType", "term", "region", "platform"]);
  const term = buildPicker(fam[0], fam).find((g) => g.key === "term")!;
  assert.deepEqual(term.options.map((o) => o.label), ["1 year", "No expiry"]);
});

test("members that differ only by their own label get a single Option group", () => {
  const fam = [v("a", { variantLabel: "Retail", priceCents: 3000 }), v("b", { variantLabel: "OEM", priceCents: 2000 })];
  const groups = buildPicker(fam[0], fam);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].key, "variant");
  assert.deepEqual(groups[0].options.map((o) => [o.label, o.selected]), [["OEM", false], ["Retail", true]]);
});

test("a current variant missing from the list is still included", () => {
  const groups = buildPicker(grid[0], [grid[1], grid[2]]);
  assert.ok(groups.length > 0);
  assert.ok(groups.flatMap((g) => g.options).some((o) => o.selected && o.target.id === "a"));
});

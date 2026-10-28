// Production-readiness tests for the importer: stable identity, stable URLs, variant families,
// price basis, availability, diff and approval. All data here is synthetic test data.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { canPurchase } from "../../src/lib/format.ts";
import type { Product } from "../../src/types/catalogue.ts";
import { toStorefrontProduct } from "./adapter.ts";
import { planApproval } from "./approval.ts";
import { diffCatalogues } from "./diff.ts";
import { mergeApproved } from "./merge.ts";
import { netFromGross, parseAvailability, parseVatClass, type NormalizeContext } from "./normalize.ts";
import { parseText } from "./parsers/index.ts";
import { runPipeline } from "./pipeline.ts";
import { assignSlugs, renameSlug, validateSlugMap, type SlugMap } from "./slugmap.ts";
import type { RawRecord } from "./types.ts";

const NOW = "2030-01-01T00:00:00.000Z";
const ctx: NormalizeContext = { website: "TEST FIXTURE", imagesAuthorized: false, mapping: {}, priceBasis: "net", now: NOW };

const rec = (o: RawRecord = {}): RawRecord => ({
  id: "SRC-1", name: "Alpha Tool", brand: "Test Fixture Publisher", category: "Fixture Tools", price: "10.00",
  duration: "1 year", devices: "1", region: "EU", availability: "in stock", description: "TEST FIXTURE", ...o,
});

function run(records: RawRecord[], slugMap: SlugMap = {}, overrides: Partial<NormalizeContext> = {}) {
  const parsed = parseText("json", JSON.stringify(records), "inline.json");
  return runPipeline({ parsed, format: "json", sourcePath: "inline.json", slugMap, ctx: { ...ctx, ...overrides } });
}

// ---------- source ids ----------

test("product id follows the source id, not the name", () => {
  const a = run([rec()]).catalogue.products[0];
  const b = run([rec({ name: "Alpha Tool Renamed" })]).catalogue.products[0];
  assert.equal(a.id, b.id);
  assert.match(a.id, /^prd_[0-9a-f]{12}$/);
  assert.equal(a.source.id, "SRC-1");
});

test("two records with the same source id are reported as duplicates, first wins", () => {
  const { catalogue, report } = run([rec(), rec({ name: "Alpha Tool Copy", devices: "5" })]);
  assert.equal(catalogue.products.length, 1);
  assert.equal(report.duplicates.length, 1);
});

// ---------- stable slugs ----------

test("a rename in the source does not change the pinned URL", () => {
  const first = run([rec()]);
  assert.equal(first.catalogue.products[0].slug, "alpha-tool");
  const second = run([rec({ name: "Alpha Tool Pro Edition" })], first.slugMap);
  assert.equal(second.catalogue.products[0].slug, "alpha-tool");
});

test("adding a similarly named product never moves an existing URL, whatever the file order", () => {
  const first = run([rec()]);
  const other = rec({ id: "SRC-2", name: "Alpha Tool", devices: "3" });
  for (const order of [[rec(), other], [other, rec()]]) {
    const { catalogue } = run(order, first.slugMap);
    assert.equal(catalogue.products.find((p) => p.source.id === "SRC-1")!.slug, "alpha-tool");
    const added = catalogue.products.find((p) => p.source.id === "SRC-2")!;
    assert.notEqual(added.slug, "alpha-tool");
    assert.match(added.slug, /^alpha-tool-[0-9a-f]{6}$/);
  }
});

test("first-run slugs do not depend on the order of the source file", () => {
  const a = rec({ id: "SRC-1" });
  const b = rec({ id: "SRC-2", devices: "3" });
  const slugs = (records: RawRecord[]) => Object.fromEntries(run(records).catalogue.products.map((p) => [p.source.id, p.slug]));
  assert.deepEqual(slugs([a, b]), slugs([b, a]));
});

test("renameSlug keeps the old slug as an alias and guards against collisions", () => {
  let map: SlugMap = run([rec(), rec({ id: "SRC-2", name: "Beta Tool" })]).slugMap;
  const [id1, id2] = Object.keys(map);
  const old = map[id1].slug;
  map = renameSlug(map, id1, "alpha-renamed");
  assert.equal(map[id1].slug, "alpha-renamed");
  assert.deepEqual(map[id1].aliases, [old]);
  assert.throws(() => renameSlug(map, id2, old), /already used/); // an alias stays reserved
  assert.throws(() => renameSlug(map, id1, "Not A Slug"), /not a valid slug/);
  assert.throws(() => renameSlug(map, "prd_missing", "x"), /unknown product id/);
  assert.deepEqual(validateSlugMap(map), []);
  // the product now exposes the alias so the storefront can redirect it
  const again = run([rec(), rec({ id: "SRC-2", name: "Beta Tool" })], map).catalogue.products.find((p) => p.id === id1)!;
  assert.equal(again.slug, "alpha-renamed");
  assert.deepEqual(again.slugAliases, [old]);
});

test("slug map validation catches a slug owned by two products", () => {
  const bad = { a: { slug: "x", aliases: [] }, b: { slug: "y", aliases: ["x"] } };
  assert.match(validateSlugMap(bad)[0], /both a and b/);
  assert.deepEqual(assignSlugs([{ id: "a", desired: "x" }], {}).added, ["a"]);
});

// ---------- variant families ----------

test("flat feed: rows sharing a group id become one family of separate purchasable products", () => {
  const rows = [
    rec({ id: "W-1", item_group_id: "WIN", name: "Test Win 1 PC", devices: "1", duration: "Lifetime" }),
    rec({ id: "W-3", item_group_id: "WIN", name: "Test Win 3 PCs", devices: "3", duration: "Lifetime", price: "25.00" }),
    rec({ id: "X-1", name: "Test Standalone" }),
  ];
  const { catalogue, report } = run(rows);
  const [w1, w3, solo] = ["W-1", "W-3", "X-1"].map((id) => catalogue.products.find((p) => p.source.id === id)!);
  assert.equal(w1.familyId, w3.familyId);
  assert.notEqual(w1.id, w3.id);
  assert.notEqual(w1.slug, w3.slug);
  assert.equal(w1.variantLabel, "1 device · Lifetime");
  assert.equal(w3.variantLabel, "3 devices · Lifetime");
  assert.equal(solo.familyId, solo.id);
  assert.equal(solo.variantLabel, null);
  assert.equal(report.productsWithVariants, 2);
});

// ---------- price basis ----------

test("gross source prices are converted to net and the gross figure is kept", () => {
  const { catalogue } = run([rec({ price: "12.00", list_price: "24.00" })], {}, { priceBasis: "gross", vatRateBps: 2000 });
  const p = catalogue.products[0];
  assert.equal(p.priceCents, 1000);
  assert.equal(p.listPriceCents, 2000);
  assert.equal(p.grossPriceCents, 1200);
  assert.equal(netFromGross(1190, 1900), 1000);
});

test("net source prices are stored as they are", () => {
  const p = run([rec({ price: "12.00" })]).catalogue.products[0];
  assert.equal(p.priceCents, 1200);
  assert.equal(p.grossPriceCents, null);
});

test("gross prices without a VAT rate are refused", () => {
  assert.throws(() => run([rec()], {}, { priceBasis: "gross" }), /vatRateBps/);
});

test("VAT class text maps to a class; a bare rate stays unknown", () => {
  assert.equal(parseVatClass("Standard rate"), "standard");
  assert.equal(parseVatClass("reduced"), "reduced");
  assert.equal(parseVatClass("0%"), "zero");
  assert.equal(parseVatClass("19"), "unknown");
  assert.equal(parseVatClass(undefined), "unknown");
});

// ---------- availability ----------

test("availability states, counts and the purchase rule", () => {
  const cases: [unknown, unknown, string][] = [
    ["In stock", undefined, "in-stock"],
    ["https://schema.org/InStock", undefined, "in-stock"],
    ["Out of stock", undefined, "out-of-stock"],
    ["Low stock", undefined, "low-stock"],
    ["Discontinued", undefined, "unavailable"],
    ["Pre-order", undefined, "unavailable"],
    ["in stock", 2, "low-stock"], // text says in stock but only 2 left
    ["in stock", 0, "out-of-stock"], // conflicting data: the safe reading wins
    [undefined, 10, "in-stock"],
    ["12", undefined, "in-stock"],
    ["0", undefined, "out-of-stock"],
    [undefined, undefined, "unknown"],
    ["maybe next week", undefined, "unknown"],
  ];
  for (const [text, qty, status] of cases) assert.equal(parseAvailability(text, qty).status, status, `${String(text)} / ${String(qty)}`);
  assert.equal(parseAvailability("12", undefined).quantity, 12);
  assert.deepEqual(["in-stock", "low-stock", "out-of-stock", "unavailable", "unknown"].map((s) => canPurchase(s as never)), [true, true, false, false, false]);
});

test("a product with unstated availability is imported as unknown and flagged", () => {
  const { catalogue, report } = run([rec({ availability: undefined })]);
  assert.equal(catalogue.products[0].availability.status, "unknown");
  assert.ok(report.warnings[0].issues.some((i) => i.code === "availability-unknown"));
});

// ---------- relations ----------

test("relations resolve source references to product ids; unknown references are dropped and reported", () => {
  const { catalogue, report } = run([
    rec({ id: "A", name: "Tool A", related: "B|ZZZ", upgrades: "B" }),
    rec({ id: "B", name: "Tool B", devices: "3" }),
  ]);
  const a = catalogue.products.find((p) => p.source.id === "A")!;
  const b = catalogue.products.find((p) => p.source.id === "B")!;
  assert.deepEqual(a.relations.related, [b.id]);
  assert.deepEqual(a.relations.upgrades, [b.id]);
  assert.deepEqual(b.relations.related, []);
  assert.ok(report.warnings.some((w) => w.issues.some((i) => i.code === "relation-unresolved" && i.message.includes("ZZZ"))));
});

// ---------- adapter ----------

test("staged product converts to the storefront Product; one without a price cannot", () => {
  const { catalogue } = run([rec(), rec({ id: "NOPRICE", name: "No Price Tool", price: undefined })]);
  const ok = toStorefrontProduct(catalogue.products.find((p) => p.source.id === "SRC-1")!);
  assert.ok(ok.ok);
  if (ok.ok) {
    assert.equal(ok.product.priceCents, 1000);
    assert.equal(ok.product.licenceType, "subscription");
    assert.equal(ok.product.termMonths, 12);
    assert.equal(ok.product.source.name, "TEST FIXTURE");
    assert.equal(ok.product.source.importedAt, NOW);
    assert.equal(ok.product.availability.status, "in-stock");
  }
  const bad = toStorefrontProduct(catalogue.products.find((p) => p.source.id === "NOPRICE")!);
  assert.deepEqual(bad.ok ? [] : bad.reasons, ["no price"]);
});

// ---------- diff and merge ----------

const approvedOf = (records: RawRecord[], slugMap: SlugMap = {}): Product[] =>
  run(records, slugMap).catalogue.products.flatMap((p) => {
    const a = toStorefrontProduct(p);
    return a.ok ? [a.product] : [];
  });

test("diff reports new, changed (price / availability / info), unchanged and missing products", () => {
  const base = [rec(), rec({ id: "SRC-2", name: "Beta Tool", devices: "3" }), rec({ id: "SRC-3", name: "Gamma Tool", devices: "5" }), rec({ id: "SRC-4", name: "Delta Tool", devices: "7" })];
  const before = approvedOf(base);
  const after = approvedOf([
    rec({ price: "11.00" }), // price change
    rec({ id: "SRC-2", name: "Beta Tool", devices: "3", availability: "out of stock" }), // availability change
    rec({ id: "SRC-3", name: "Gamma Tool", devices: "5", description: "TEST FIXTURE new text", quantity: "40" }), // info change (+ ignored quantity noise)
    rec({ id: "SRC-9", name: "Epsilon Tool", devices: "9" }), // new; SRC-4 is missing
  ], run(base).slugMap);
  const d = diffCatalogues(before, after);
  assert.equal(d.added.length, 1);
  assert.equal(d.added[0].name, "Epsilon Tool");
  assert.equal(d.changed.length, 3);
  assert.deepEqual(d.changed.map((c) => c.kinds).sort(), [["availability"], ["info"], ["price"]]);
  assert.deepEqual(d.missingFromSource.map((m) => m.name), ["Delta Tool"]);
  assert.equal(d.unchangedCount, 0);
});

test("a quantity-only change and a fresh importedAt are not changes", () => {
  const a = approvedOf([rec({ quantity: "10" })]);
  const parsed = parseText("json", JSON.stringify([rec({ quantity: "50" })]), "x.json");
  const later = runPipeline({ parsed, format: "json", sourcePath: "x", slugMap: run([rec()]).slugMap, ctx: { ...ctx, now: "2031-06-01T00:00:00.000Z" } }).catalogue.products.flatMap((p) => {
    const r = toStorefrontProduct(p);
    return r.ok ? [r.product] : [];
  });
  assert.equal(later[0].source.importedAt, "2031-06-01T00:00:00.000Z");
  const d = diffCatalogues(a, later);
  assert.equal(d.changed.length, 0);
  assert.equal(d.unchangedCount, 1);
});

test("merge never deletes products that vanished from the source; removal needs an explicit id", () => {
  const approved = approvedOf([rec(), rec({ id: "SRC-2", name: "Beta Tool", devices: "3" })]);
  const incoming = approvedOf([rec({ price: "11.00" })], run([rec()]).slugMap);
  const merged = mergeApproved(approved, incoming);
  assert.equal(merged.products.length, 2); // SRC-2 is kept although the source no longer lists it
  assert.equal(merged.products.find((p) => p.source.id === "SRC-1")!.priceCents, 1100);
  assert.deepEqual(merged.diff.missingFromSource.map((m) => m.name), ["Beta Tool"]);

  const beta = approved.find((p) => p.source.id === "SRC-2")!;
  const removed = mergeApproved(approved, incoming, [beta.id]);
  assert.deepEqual(removed.products.map((p) => p.source.id), ["SRC-1"]);
  assert.throws(() => mergeApproved(approved, incoming, ["prd_unknown"]), /not in the approved catalogue/);
  assert.throws(() => mergeApproved(approved, incoming, [incoming[0].id]), /present in the incoming/);
});

// ---------- approval plan (files on disk) ----------

function stage(dir: string, records: RawRecord[], slugMap: SlugMap = {}) {
  const { catalogue, slugMap: next } = run(records, slugMap);
  mkdirSync(dir, { recursive: true });
  const w = (f: string, d: unknown) => writeFileSync(join(dir, f), JSON.stringify(d));
  w("products.json", catalogue.products);
  w("categories.json", catalogue.categories);
  w("publishers.json", catalogue.publishers);
  w("slug-map.json", next);
  return next;
}

test("approval plan: first approval, later price change, and a refused slug move", () => {
  const root = mkdtempSync(join(tmpdir(), "catalogue-approval-"));
  try {
    const staged = join(root, "staging");
    const approved = join(root, "approved");
    const map = stage(staged, [rec(), rec({ id: "NOPRICE", name: "No Price Tool", price: undefined, devices: "9" })]);

    const first = planApproval(staged, approved);
    assert.equal(first.ok, true, first.errors.join("; "));
    assert.equal(first.diff.added.length, 1);
    assert.deepEqual(first.notApprovable, [{ product: "no-price-tool", reasons: ["no price"] }]);
    assert.equal(first.next!.products.length, 1);
    assert.equal(first.next!.publishers[0].slug, "test-fixture-publisher");
    assert.equal(first.next!.publishers[0].description, ""); // never invented

    // write it as the approve CLI would, then stage a later import with a new price
    mkdirSync(approved, { recursive: true });
    for (const [f, d] of [["products.json", first.next!.products], ["categories.json", first.next!.categories], ["publishers.json", first.next!.publishers], ["slug-map.json", first.next!.slugMap]] as const) {
      writeFileSync(join(approved, f), JSON.stringify(d));
    }
    stage(staged, [rec({ price: "12.00" })], map);
    const second = planApproval(staged, approved);
    assert.equal(second.ok, true, second.errors.join("; "));
    assert.deepEqual(second.diff.changed.map((c) => c.kinds), [["price"]]);

    // a staged slug map that moves an approved slug without keeping the old one is refused
    const moved = JSON.parse(readFileSync(join(staged, "slug-map.json"), "utf8")) as SlugMap;
    const id = Object.keys(moved).find((k) => moved[k].slug === "alpha-tool")!;
    moved[id] = { slug: "alpha-moved", aliases: [] };
    writeFileSync(join(staged, "slug-map.json"), JSON.stringify(moved));
    const refused = planApproval(staged, approved);
    assert.equal(refused.ok, false);
    assert.match(refused.errors.join("\n"), /without keeping the old one as an alias/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("approval plan refuses an empty staging directory", () => {
  const root = mkdtempSync(join(tmpdir(), "catalogue-approval-"));
  try {
    const plan = planApproval(join(root, "nothing"), join(root, "approved"));
    assert.equal(plan.ok, false);
    assert.match(plan.errors[0], /nothing to approve/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

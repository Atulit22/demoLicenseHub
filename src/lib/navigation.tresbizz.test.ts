import assert from "node:assert/strict";
import { test } from "node:test";
import { loadTresbizzCatalogue } from "../server/repositories/tresbizzCatalogue";
import { PRIMARY_NAVIGATION } from "./navigation.config";
import { parseNavigationConfig } from "./navigationConfig";

// The storefront menus describe the Tresbizz price list and nothing else: every link must lead to a product or listing that exists.
const doc = loadTresbizzCatalogue();
const slugs = new Set(doc.products.map((p) => p.slug));
const cats = new Set(doc.categories.map((c) => c.slug));
const subs = new Set(doc.subcategories.map((s) => `${s.category}/${s.slug}`));

function target(href: string) {
  const u = new URL(href, "https://x.test");
  return { path: u.pathname, category: u.searchParams.get("category"), subcategory: u.searchParams.get("subcategory"), q: u.searchParams.get("q") };
}

test("there is one menu per Tresbizz category and the config is valid", () => {
  assert.deepEqual(PRIMARY_NAVIGATION.length, doc.categories.length);
  assert.equal(parseNavigationConfig(JSON.parse(JSON.stringify(PRIMARY_NAVIGATION))).ok, true);
});

test("every menu link leads to an existing product, category or subcategory; no search links, no placeholders", () => {
  const reached = new Set<string>();
  for (const menu of PRIMARY_NAVIGATION) {
    const refs = [...menu.categoryLinks, ...menu.sections.flatMap((s) => s.items)];
    for (const r of refs) {
      assert.ok(r.slug || r.href, `${menu.slug}: "${r.label}" has neither a product nor a link`);
      assert.ok(!/announced|coming soon|placeholder|lorem/i.test(r.label), r.label);
      if (r.slug) { assert.ok(slugs.has(r.slug), `${menu.slug}: unknown product ${r.slug}`); reached.add(r.slug); }
      if (r.href) {
        const t = target(r.href);
        assert.equal(t.path, "/products", r.href);
        assert.equal(t.q, null, `${r.href}: a free-text search is not a menu destination`);
        assert.ok(t.category && cats.has(t.category), `${r.href}: unknown category`);
        if (t.subcategory) assert.ok(subs.has(`${t.category}/${t.subcategory}`), `${r.href}: unknown subcategory`);
      }
    }
    const va = target(menu.viewAll);
    assert.ok(va.category && cats.has(va.category), `${menu.slug}: View All goes to an unknown category`);
    if (menu.promo) assert.ok(slugs.has(menu.promo.slug), `${menu.slug}: unknown promo product`);
  }
  for (const s of slugs) assert.ok(reached.has(s), `${s} is not reachable from any menu`);
});

test("no publisher or product Tresbizz does not sell appears in the menus", () => {
  const text = JSON.stringify(PRIMARY_NAVIGATION).toLowerCase();
  for (const word of ["kaspersky", "nordvpn", "rhino", "zwcad", "ashampoo", "mcafee", "norton", "avast", "surfshark", "spotify", "crunchyroll"]) assert.ok(!text.includes(word), word);
});

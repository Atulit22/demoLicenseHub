// Approval merge: how an incoming (reviewed) catalogue is folded into the approved one.
// Additive by design. Products the source stopped listing stay put; only an explicit `remove` list
// takes products out.

import type { Category, Product, Publisher } from "../../src/types/catalogue.ts";
import { diffCatalogues, type CatalogueDiff } from "./diff.ts";
import type { CategoryEntry, PublisherEntry } from "./types.ts";

export interface MergeResult {
  products: Product[];
  diff: CatalogueDiff;
  removed: string[];
}

export function mergeApproved(approved: readonly Product[], incoming: readonly Product[], remove: readonly string[] = []): MergeResult {
  const approvedIds = new Set(approved.map((p) => p.id));
  const incomingIds = new Set(incoming.map((p) => p.id));
  for (const id of remove) {
    if (!approvedIds.has(id)) throw new Error(`cannot remove "${id}": it is not in the approved catalogue`);
    if (incomingIds.has(id)) throw new Error(`cannot remove "${id}": it is present in the incoming catalogue`);
  }
  const diff = diffCatalogues(approved, incoming);
  const replace = new Map(incoming.map((p) => [p.id, p]));
  const changedIds = new Set(diff.changed.map((c) => c.id));
  const drop = new Set(remove);

  const kept = approved.filter((p) => !drop.has(p.id)).map((p) => (changedIds.has(p.id) ? replace.get(p.id)! : p));
  const added = incoming.filter((p) => !approvedIds.has(p.id));
  const products = [...kept, ...added].sort((a, b) => a.slug.localeCompare(b.slug));
  return { products, diff, removed: [...drop] };
}

/**
 * Publishers and categories of the approved catalogue: the existing ones plus the staged names, limited
 * to those some product actually uses. Descriptions are kept if present and never invented.
 */
export function mergeDirectories(
  existing: { categories: readonly Category[]; publishers: readonly Publisher[] },
  staged: { categories: readonly CategoryEntry[]; publishers: readonly PublisherEntry[] },
  products: readonly Product[],
): { categories: Category[]; publishers: Publisher[] } {
  const usedCategories = new Set(products.map((p) => p.category));
  const usedSubs = new Set(products.flatMap((p) => (p.subcategory ? [`${p.category}/${p.subcategory}`] : [])));
  const usedPublishers = new Set(products.map((p) => p.publisher));

  const categories = new Map<string, Category>(existing.categories.map((c) => [c.slug, { ...c, subcategories: [...(c.subcategories ?? [])] }]));
  for (const c of staged.categories) {
    const cur = categories.get(c.slug) ?? { slug: c.slug, name: c.name, description: "", subcategories: [] };
    const subs = new Map((cur.subcategories ?? []).map((s) => [s.slug, s]));
    for (const s of c.subcategories) subs.set(s.slug, s);
    categories.set(c.slug, { ...cur, name: c.name, subcategories: [...subs.values()] });
  }
  const publishers = new Map<string, Publisher>(existing.publishers.map((p) => [p.slug, p]));
  for (const p of staged.publishers) publishers.set(p.slug, { slug: p.slug, name: p.name, description: publishers.get(p.slug)?.description ?? "" });

  return {
    categories: [...categories.values()]
      .filter((c) => usedCategories.has(c.slug))
      .map((c) => ({ ...c, subcategories: (c.subcategories ?? []).filter((s) => usedSubs.has(`${c.slug}/${s.slug}`)) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    publishers: [...publishers.values()].filter((p) => usedPublishers.has(p.slug)).sort((a, b) => a.name.localeCompare(b.name)),
  };
}

// Review pipeline: staged catalogue + approved catalogue -> what approving would do, or a refusal.
// Used by `catalogue:diff` (read-only) and `catalogue:approve` (writes only with --yes).

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { assertConsistent } from "../../src/lib/catalogue/repository.ts";
import type { CatalogueData, Category, Product, Publisher } from "../../src/types/catalogue.ts";
import { toStorefrontProduct } from "./adapter.ts";
import type { CatalogueDiff } from "./diff.ts";
import { mergeApproved, mergeDirectories } from "./merge.ts";
import { validateSlugMap, type SlugMap } from "./slugmap.ts";
import type { CatalogueProduct, CategoryEntry, PublisherEntry } from "./types.ts";
import { validateCatalogue } from "./validate.ts";

function readJson<T>(dir: string, file: string, fallback: T): T {
  const path = join(dir, file);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : fallback;
}

export interface ApprovalPlan {
  ok: boolean;
  /** Reasons the approval cannot go ahead. Empty when ok. */
  errors: string[];
  /** Staged products left out because the storefront cannot work without something they lack. */
  notApprovable: { product: string; reasons: string[] }[];
  diff: CatalogueDiff;
  removed: string[];
  next: (CatalogueData & { slugMap: SlugMap }) | null;
}

export function planApproval(stagedDir: string, approvedDir: string, remove: readonly string[] = []): ApprovalPlan {
  const errors: string[] = [];
  const staged = {
    products: readJson<CatalogueProduct[]>(stagedDir, "products.json", []),
    categories: readJson<CategoryEntry[]>(stagedDir, "categories.json", []),
    publishers: readJson<PublisherEntry[]>(stagedDir, "publishers.json", []),
    slugMap: readJson<SlugMap>(stagedDir, "slug-map.json", {}),
  };
  if (staged.products.length === 0) errors.push(`nothing to approve: ${join(stagedDir, "products.json")} is missing or empty (run catalogue:import first)`);
  errors.push(...validateSlugMap(staged.slugMap).map((e) => `staged slug map: ${e}`));

  for (const r of validateCatalogue(staged)) for (const i of r.issues) if (i.level === "error") errors.push(`staged ${r.location}: [${i.code}] ${i.message}`);

  const incoming: Product[] = [];
  const notApprovable: ApprovalPlan["notApprovable"] = [];
  for (const p of staged.products) {
    const a = toStorefrontProduct(p);
    if (a.ok) incoming.push(a.product);
    else notApprovable.push({ product: p.slug, reasons: a.reasons });
  }

  const approved = {
    products: readJson<Product[]>(approvedDir, "products.json", []),
    categories: readJson<Category[]>(approvedDir, "categories.json", []),
    publishers: readJson<Publisher[]>(approvedDir, "publishers.json", []),
    slugMap: readJson<SlugMap>(approvedDir, "slug-map.json", {}),
  };

  // A slug that is already approved must not move: the staged map has to agree with the approved one.
  for (const [id, entry] of Object.entries(approved.slugMap)) {
    const next = staged.slugMap[id];
    if (next && next.slug !== entry.slug && !next.aliases.includes(entry.slug)) errors.push(`slug of ${id} changed from "${entry.slug}" to "${next.slug}" without keeping the old one as an alias`);
  }

  let merged;
  try {
    merged = mergeApproved(approved.products, incoming, remove);
  } catch (e) {
    return { ok: false, errors: [...errors, (e as Error).message], notApprovable, diff: { added: [], missingFromSource: [], changed: [], unchangedCount: 0 }, removed: [], next: null };
  }
  const directories = mergeDirectories(approved, staged, merged.products);
  const next = { products: merged.products, ...directories, slugMap: { ...approved.slugMap, ...staged.slugMap } };
  try {
    assertConsistent(next);
  } catch (e) {
    errors.push(`the merged catalogue is not servable: ${(e as Error).message}`);
  }
  return { ok: errors.length === 0, errors, notApprovable, diff: merged.diff, removed: merged.removed, next: errors.length === 0 ? next : null };
}

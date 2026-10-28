// Catalogue diff: what would change if an incoming catalogue were approved. Pure and read-only.

import type { Product } from "../../src/types/catalogue.ts";

export interface FieldChange {
  field: string;
  before: unknown;
  after: unknown;
}

export type ChangeKind = "price" | "availability" | "info";

export interface ProductRef {
  id: string;
  slug: string;
  name: string;
}

export interface ProductChange extends ProductRef {
  kinds: ChangeKind[];
  changes: FieldChange[];
}

export interface CatalogueDiff {
  added: ProductRef[];
  /**
   * In the approved catalogue but absent from the incoming one. These are NEVER removed automatically:
   * a feed that drops a product (or fails to list it for a day) must not delete it from the shop.
   */
  missingFromSource: ProductRef[];
  changed: ProductChange[];
  unchangedCount: number;
}

const PRICE_FIELDS = new Set(["priceCents", "listPriceCents", "grossPriceCents", "vatClass"]);
/** Bookkeeping that changes on every import and says nothing about the product. */
const IGNORED = new Set(["source.importedAt", "availability.quantity"]);

const ref = (p: Product): ProductRef => ({ id: p.id, slug: p.slug, name: p.name });

/** Flattens one level of nested objects (availability, source, requirements...) into dotted paths. */
function flatten(p: Product): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const [k, v] of Object.entries(p)) {
    if (v !== null && typeof v === "object" && !Array.isArray(v) && (k === "availability" || k === "source" || k === "requirements" || k === "relations")) {
      for (const [k2, v2] of Object.entries(v as Record<string, unknown>)) out.set(`${k}.${k2}`, v2);
    } else out.set(k, v);
  }
  return out;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function diffProduct(before: Product, after: Product): ProductChange | null {
  const a = flatten(before);
  const b = flatten(after);
  const changes: FieldChange[] = [];
  for (const field of new Set([...a.keys(), ...b.keys()])) {
    if (IGNORED.has(field)) continue;
    if (!same(a.get(field), b.get(field))) changes.push({ field, before: a.get(field) ?? null, after: b.get(field) ?? null });
  }
  if (changes.length === 0) return null;
  const kinds = new Set<ChangeKind>();
  for (const c of changes) kinds.add(PRICE_FIELDS.has(c.field) ? "price" : c.field === "availability.status" || c.field === "availability.text" ? "availability" : "info");
  return { ...ref(after), kinds: [...kinds], changes };
}

export function diffCatalogues(approved: readonly Product[], incoming: readonly Product[]): CatalogueDiff {
  const old = new Map(approved.map((p) => [p.id, p]));
  const fresh = new Map(incoming.map((p) => [p.id, p]));
  const diff: CatalogueDiff = { added: [], missingFromSource: [], changed: [], unchangedCount: 0 };
  for (const p of incoming) {
    const prev = old.get(p.id);
    if (!prev) diff.added.push(ref(p));
    else {
      const change = diffProduct(prev, p);
      if (change) diff.changed.push(change);
      else diff.unchangedCount++;
    }
  }
  for (const p of approved) if (!fresh.has(p.id)) diff.missingFromSource.push(ref(p));
  return diff;
}

export function formatDiff(d: CatalogueDiff): string {
  const count = (kind: ChangeKind) => d.changed.filter((c) => c.kinds.includes(kind)).length;
  const lines = [
    `  new products              ${d.added.length}`,
    `  changed products          ${d.changed.length}`,
    `    price changes           ${count("price")}`,
    `    availability changes    ${count("availability")}`,
    `    other information       ${count("info")}`,
    `  unchanged                 ${d.unchangedCount}`,
    `  missing from the source   ${d.missingFromSource.length}   (kept; remove explicitly with --remove)`,
  ];
  for (const a of d.added.slice(0, 20)) lines.push(`  + ${a.slug}`);
  for (const c of d.changed.slice(0, 20)) lines.push(`  ~ ${c.slug}: ${c.changes.map((x) => x.field).join(", ")}`);
  for (const m of d.missingFromSource.slice(0, 20)) lines.push(`  ? ${m.slug} (${m.id}) not in source`);
  return lines.join("\n");
}

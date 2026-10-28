// Stable URLs. A product's slug is decided once and then pinned to its stable id in a small JSON file
// (the slug map). Renaming a product in the source, or adding a similarly named one, therefore never
// changes an existing URL. A deliberate slug change keeps the old slug as an alias that redirects.
//
//   { "prd_ab12...": { "slug": "windows-11-pro-1-pc", "aliases": ["win11-pro"] } }
//
// Entries are never deleted: a slug stays reserved even if its product leaves the feed, so it cannot
// be handed to a different product later.

import { shortHash, SLUG_RE, slugify } from "./util.ts";

export type SlugMap = Record<string, { slug: string; aliases: string[] }>;

export interface SlugRequest {
  id: string;
  /** The slug the name would produce. Used only when the id has no pinned slug yet. */
  desired: string;
}

const reserved = (map: SlugMap): Set<string> => new Set(Object.values(map).flatMap((e) => [e.slug, ...e.aliases]));

/**
 * Returns a new map containing a slug for every requested id. Existing entries are returned
 * untouched; new ids get `desired`, or `desired-<id hash>` if that is taken. Requests are processed in
 * id order so the result does not depend on the order of the source file.
 */
export function assignSlugs(requests: readonly SlugRequest[], existing: SlugMap): { map: SlugMap; added: string[] } {
  const map: SlugMap = { ...existing };
  const taken = reserved(map);
  const added: string[] = [];
  for (const { id, desired } of [...requests].sort((a, b) => a.id.localeCompare(b.id))) {
    if (map[id]) continue;
    const base = SLUG_RE.test(desired) ? desired : `product-${shortHash(id, 6)}`;
    let slug = base;
    if (taken.has(slug)) slug = `${base}-${shortHash(id, 6)}`;
    for (let n = 2; taken.has(slug); n++) slug = `${base}-${shortHash(id, 6)}-${n}`;
    taken.add(slug);
    map[id] = { slug, aliases: [] };
    added.push(id);
  }
  return { map, added };
}

/** Deliberately changes a product's URL. The old slug becomes an alias that redirects to the new one. */
export function renameSlug(existing: SlugMap, id: string, newSlug: string): SlugMap {
  const entry = existing[id];
  if (!entry) throw new Error(`unknown product id "${id}"`);
  const slug = slugify(newSlug);
  if (slug !== newSlug || !SLUG_RE.test(slug)) throw new Error(`"${newSlug}" is not a valid slug`);
  if (slug === entry.slug) return existing;
  for (const [otherId, other] of Object.entries(existing)) {
    if (otherId !== id && (other.slug === slug || other.aliases.includes(slug))) throw new Error(`slug "${slug}" is already used by ${otherId}`);
  }
  return { ...existing, [id]: { slug, aliases: [...new Set([...entry.aliases.filter((a) => a !== slug), entry.slug])] } };
}

/** Checks a map read from disk: shape, slug syntax, and that no slug or alias belongs to two ids. */
export function validateSlugMap(map: unknown): string[] {
  const errors: string[] = [];
  if (typeof map !== "object" || map === null || Array.isArray(map)) return ["slug map must be a JSON object keyed by product id"];
  const owner = new Map<string, string>();
  for (const [id, entry] of Object.entries(map as Record<string, unknown>)) {
    const e = entry as { slug?: unknown; aliases?: unknown };
    if (typeof e?.slug !== "string" || !SLUG_RE.test(e.slug)) {
      errors.push(`${id}: invalid slug`);
      continue;
    }
    if (!Array.isArray(e.aliases) || e.aliases.some((a) => typeof a !== "string" || !SLUG_RE.test(a))) errors.push(`${id}: aliases must be valid slugs`);
    for (const s of [e.slug, ...(Array.isArray(e.aliases) ? (e.aliases as string[]) : [])]) {
      const prev = owner.get(s);
      if (prev && prev !== id) errors.push(`slug "${s}" is used by both ${prev} and ${id}`);
      owner.set(s, id);
    }
  }
  return errors;
}

// Validation of an administrator-edited storefront menu configuration (the NavItemConfig[] shape of navigation.config.ts). Pure: no I/O, so the
// same rules run when it is saved and again when it is read for a page, and a stored value that somehow became invalid is ignored rather than
// breaking every page's header.
//
// What an editor can and cannot do: names, order, product slugs and links are theirs to change. Every link must stay on this site (a path
// starting with a single "/"): a menu is not a place to send customers elsewhere, and "javascript:" or "//host" links are refused. No price,
// stock or discount can be stored here; products are named by slug and resolved from the catalogue at render time (lib/navigation.ts).

import type { NavItemConfig, NavItemRef, NavSectionConfig } from "./navigation.config";

export type NavResult = { ok: true; value: NavItemConfig[] } | { ok: false; errors: string[] };

export const NAV_LIMITS = { menus: 12, categoryLinks: 12, sections: 6, itemsPerSection: 14, label: 120, href: 300 } as const;

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CONTROL = /[\u0000-\u001f\u007f]/; // labels are rendered as text by React, so < and > are harmless there
const HREF_UNSAFE = /[\u0000-\u001f\u007f<>]/;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** A link that stays on this site: "/" then not another "/" or "\", no scheme, no control characters. */
export function isInternalPath(v: unknown): v is string {
  return typeof v === "string" && v.length <= NAV_LIMITS.href && /^\/(?![/\\])/.test(v) && !HREF_UNSAFE.test(v) && !/^\/+[a-z][a-z0-9+.-]*:/i.test(v);
}

function unknownKeys(o: Record<string, unknown>, allowed: readonly string[], where: string, errors: string[]) {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) errors.push(`${where}: "${k}" is not a setting menus have`);
}

function label(v: unknown, where: string, errors: string[], max: number = NAV_LIMITS.label): string {
  if (typeof v !== "string" || v.trim().length < 1 || v.trim().length > max || CONTROL.test(v)) {
    errors.push(`${where}: the label must be 1 to ${max} characters, without control characters`);
    return "";
  }
  return v.trim();
}

function ref(v: unknown, where: string, errors: string[]): NavItemRef | null {
  if (!isRecord(v)) {
    errors.push(`${where}: must be an object with a label`);
    return null;
  }
  unknownKeys(v, ["label", "slug", "href"], where, errors);
  const out: NavItemRef = { label: label(v.label, where, errors) };
  if (v.slug !== undefined) {
    if (typeof v.slug !== "string" || !SLUG_RE.test(v.slug) || v.slug.length > 120) errors.push(`${where}: slug must be a product slug (lower-case letters, digits, hyphens)`);
    else out.slug = v.slug;
  }
  if (v.href !== undefined) {
    if (!isInternalPath(v.href)) errors.push(`${where}: href must be a path on this site, starting with a single "/"`);
    else out.href = v.href;
  }
  return out;
}

export function parseNavigationConfig(input: unknown): NavResult {
  const errors: string[] = [];
  if (!Array.isArray(input) || input.length < 1 || input.length > NAV_LIMITS.menus) return { ok: false, errors: [`menus must be a list of 1 to ${NAV_LIMITS.menus} entries`] };
  const seen = new Set<string>();
  const menus: NavItemConfig[] = [];
  input.forEach((raw, mi) => {
    const where = `menu ${mi + 1}`;
    if (!isRecord(raw)) return void errors.push(`${where}: must be an object`);
    unknownKeys(raw, ["slug", "label", "categoryLinks", "sections", "promo", "viewAll"], where, errors);
    const slug = typeof raw.slug === "string" && SLUG_RE.test(raw.slug) && raw.slug.length <= 40 ? raw.slug : (errors.push(`${where}: slug must be 1 to 40 lower-case letters, digits or hyphens`), "");
    if (slug && seen.has(slug)) errors.push(`${where}: slug "${slug}" is used twice`);
    seen.add(slug);
    const name = label(raw.label, where, errors, 30);
    const links = raw.categoryLinks === undefined ? [] : Array.isArray(raw.categoryLinks) && raw.categoryLinks.length <= NAV_LIMITS.categoryLinks ? raw.categoryLinks : (errors.push(`${where}: categoryLinks must be a list of at most ${NAV_LIMITS.categoryLinks}`), []);
    const categoryLinks = links.map((l, i) => ref(l, `${where}, category link ${i + 1}`, errors)).filter((x): x is NavItemRef => x !== null);
    const sectionsIn = raw.sections === undefined ? [] : Array.isArray(raw.sections) && raw.sections.length <= NAV_LIMITS.sections ? raw.sections : (errors.push(`${where}: sections must be a list of at most ${NAV_LIMITS.sections}`), []);
    const sections: NavSectionConfig[] = [];
    sectionsIn.forEach((s, si) => {
      const sw = `${where}, section ${si + 1}`;
      if (!isRecord(s)) return void errors.push(`${sw}: must be an object`);
      unknownKeys(s, ["title", "items"], sw, errors);
      const items = Array.isArray(s.items) && s.items.length <= NAV_LIMITS.itemsPerSection ? s.items : (errors.push(`${sw}: items must be a list of at most ${NAV_LIMITS.itemsPerSection}`), []);
      const section: NavSectionConfig = { items: items.map((it, ii) => ref(it, `${sw}, item ${ii + 1}`, errors)).filter((x): x is NavItemRef => x !== null) };
      if (s.title !== undefined) section.title = label(s.title, `${sw} title`, errors);
      sections.push(section);
    });
    let promo: { slug: string } | undefined;
    if (raw.promo !== undefined) {
      if (isRecord(raw.promo) && typeof raw.promo.slug === "string" && SLUG_RE.test(raw.promo.slug) && Object.keys(raw.promo).length === 1) promo = { slug: raw.promo.slug };
      else errors.push(`${where}: promo must be { "slug": "<product slug>" }`);
    }
    if (!isInternalPath(raw.viewAll)) errors.push(`${where}: viewAll must be a path on this site, starting with a single "/"`);
    menus.push({ slug, label: name, categoryLinks, sections, ...(promo ? { promo } : {}), viewAll: typeof raw.viewAll === "string" ? raw.viewAll : "" });
  });
  return errors.length ? { ok: false, errors: errors.slice(0, 25) } : { ok: true, value: menus };
}

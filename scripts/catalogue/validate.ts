import { AVAILABILITY_STATUSES, VAT_CLASSES } from "../../src/types/catalogue.ts";
import type { Catalogue, CatalogueProduct, Issue } from "./types.ts";
import { isHttpUrl, SLUG_RE } from "./util.ts";

const err = (code: string, message: string): Issue => ({ level: "error", code, message });
const warn = (code: string, message: string): Issue => ({ level: "warning", code, message });

/**
 * Per-product checks. An error means the product must not enter the dataset; a warning means it
 * can, but the report flags it (missing price, image, description...).
 */
export function validateProduct(p: CatalogueProduct): Issue[] {
  const out: Issue[] = [];
  if (!p.name?.trim()) out.push(err("name-missing", "product name is missing"));
  if (!p.id) out.push(err("id-missing", "product has no stable id"));
  if (!p.familyId) out.push(err("family-missing", "product has no familyId"));
  if (!(AVAILABILITY_STATUSES as readonly string[]).includes(p.availability.status)) out.push(err("availability-invalid", `unknown availability status "${p.availability.status}"`));
  if (!(VAT_CLASSES as readonly string[]).includes(p.vatClass)) out.push(err("vat-class-invalid", `unknown VAT class "${p.vatClass}"`));
  for (const a of p.slugAliases) if (!SLUG_RE.test(a) || a === p.slug) out.push(err("slug-alias-invalid", `slug alias "${a}" is invalid or equals the slug`));
  if (!p.slug || !SLUG_RE.test(p.slug)) out.push(err("slug-invalid", `slug "${p.slug}" is not a valid slug`));
  if (!p.publisher) out.push(err("publisher-missing", "no publisher in the source"));
  if (!p.category) out.push(err("category-missing", "no category in the source"));
  if (p.publisher && !SLUG_RE.test(p.publisher)) out.push(err("publisher-invalid", `publisher slug "${p.publisher}" is invalid`));
  if (p.category && !SLUG_RE.test(p.category)) out.push(err("category-invalid", `category slug "${p.category}" is invalid`));
  if (p.source.url && !isHttpUrl(p.source.url)) out.push(err("source-url-invalid", `source URL "${p.source.url}" is not an http(s) URL`));
  if (p.currency !== "EUR") out.push(err("currency-invalid", "currency must be EUR"));

  for (const [field, v] of [["priceCents", p.priceCents], ["listPriceCents", p.listPriceCents], ["subscriptionPriceCents", p.subscriptionPriceCents]] as const) {
    if (v !== null && (!Number.isInteger(v) || v < 0)) out.push(err("price-invalid", `${field} must be a non-negative integer (cents), got ${v}`));
  }
  if (p.priceCents === null) out.push(warn("price-missing", "no price in the source"));
  if (p.grossPriceCents !== null && p.priceCents !== null && p.grossPriceCents < p.priceCents) out.push(err("gross-below-net", "VAT-inclusive price is lower than the net price"));
  if (p.priceCents !== null && p.listPriceCents !== null && p.listPriceCents < p.priceCents) {
    out.push(warn("list-price-below-price", "list price is lower than the selling price; cards will not show it"));
  }
  if (!p.description && !p.shortDescription) out.push(warn("description-missing", "no description in the source"));
  if (p.images.length === 0) out.push(warn("image-missing", "no image in the source"));
  for (const img of p.images) {
    if (!img.url && !img.localPath) out.push(err("image-empty", "image entry has neither a URL nor a local path"));
    if (img.url && !isHttpUrl(img.url)) out.push(err("image-url-invalid", `image URL "${img.url}" is not an http(s) URL`));
    if (img.localPath && !img.localPath.startsWith("/")) out.push(err("image-path-invalid", `local image path "${img.localPath}" must start with "/"`));
    if (img.rights === "authorized" && !img.rightsRef) out.push(warn("rights-ref-missing", "image is marked authorised but no permission reference is recorded"));
  }
  if (p.images.filter((i) => i.role === "primary").length > 1) out.push(err("image-primary-multiple", "more than one primary image"));
  return out;
}

/** Whole-dataset checks: referential integrity, uniqueness, images shared between products. */
export function validateCatalogue(c: Catalogue): { location: string; issues: Issue[] }[] {
  const results: { location: string; issues: Issue[] }[] = [];
  const add = (location: string, issue: Issue) => {
    const found = results.find((r) => r.location === location);
    if (found) found.issues.push(issue);
    else results.push({ location, issues: [issue] });
  };

  const categories = new Map(c.categories.map((x) => [x.slug, x]));
  const publishers = new Set(c.publishers.map((x) => x.slug));
  const ids = new Map<string, string>();
  const slugs = new Map<string, string>();
  const imageOwner = new Map<string, CatalogueProduct>();

  for (const p of c.products) {
    const at = p.slug || p.id;
    for (const i of validateProduct(p)) if (i.level === "error") add(at, i);
    if (ids.has(p.id)) add(at, err("id-duplicate", `id ${p.id} also used by ${ids.get(p.id)}`));
    if (slugs.has(p.slug)) add(at, err("slug-duplicate", `slug also used by ${slugs.get(p.slug)}`));
    for (const a of p.slugAliases) if (slugs.has(a) && slugs.get(a) !== p.id) add(at, err("slug-alias-taken", `alias "${a}" is used by another product`));
    ids.set(p.id, p.slug);
    slugs.set(p.slug, p.id);
    if (p.publisher && !publishers.has(p.publisher)) add(at, err("publisher-unknown", `publisher "${p.publisher}" is not in publishers`));
    if (p.category) {
      const cat = categories.get(p.category);
      if (!cat) add(at, err("category-unknown", `category "${p.category}" is not in categories`));
      else if (p.subcategory && !cat.subcategories.some((s) => s.slug === p.subcategory)) add(at, err("subcategory-unknown", `subcategory "${p.subcategory}" is not under "${p.category}"`));
    }
    for (const img of p.images) {
      const ref = img.url ?? img.localPath;
      if (!ref) continue;
      const owner = imageOwner.get(ref);
      // Variants of one family legitimately share artwork; the same image on unrelated products is suspicious.
      if (owner && owner.id !== p.id && owner.familyId !== p.familyId) add(at, warn("image-shared", `image ${ref} is also used by another product; check the association`));
      imageOwner.set(ref, p);
    }
  }
  for (const p of c.products) {
    for (const kind of ["related", "recommended", "bundles", "upgrades"] as const) {
      for (const rel of p.relations[kind]) if (!ids.has(rel)) add(p.slug || p.id, err("relation-unknown", `${kind} references unknown product "${rel}"`));
    }
  }
  for (const pub of c.publishers) {
    if (!c.products.some((p) => p.publisher === pub.slug)) add(`publisher:${pub.slug}`, err("publisher-unused", "publisher has no products"));
  }
  for (const cat of c.categories) {
    if (!c.products.some((p) => p.category === cat.slug)) add(`category:${cat.slug}`, err("category-unused", "category has no products"));
  }
  return results;
}

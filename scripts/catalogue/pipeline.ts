import { normalizeRecord, type NormalizeContext, type Normalized } from "./normalize.ts";
import { assignSlugs, type SlugMap } from "./slugmap.ts";
import { validateCatalogue, validateProduct } from "./validate.ts";
import type {
  Catalogue,
  CategoryEntry,
  ImportReport,
  Issue,
  ParsedSource,
  PublisherEntry,
  ReportEntry,
  SourceFormat,
} from "./types.ts";
import { slugify } from "./util.ts";

export interface PipelineInput {
  parsed: ParsedSource;
  format: SourceFormat;
  sourcePath: string;
  ctx: NormalizeContext;
  /** Slugs pinned by earlier imports (the approved catalogue's slug map). Entries are never changed here. */
  slugMap?: SlugMap;
}

export interface PipelineResult {
  catalogue: Catalogue;
  report: ImportReport;
  /** The input map plus entries for products seen for the first time. Write it next to the catalogue. */
  slugMap: SlugMap;
}

/** SOURCE records -> NORMALIZER -> VALIDATOR -> de-duplication -> CATALOGUE + REPORT. */
export function runPipeline({ parsed, format, sourcePath, ctx, slugMap = {} }: PipelineInput): PipelineResult {
  if (ctx.priceBasis === "gross" && !(Number.isInteger(ctx.vatRateBps) && (ctx.vatRateBps as number) >= 0 && (ctx.vatRateBps as number) <= 10_000)) {
    throw new Error('priceBasis "gross" needs vatRateBps, a whole number of basis points (e.g. 2000 for 20%)');
  }
  const accepted = new Map<string, { id: string; location: string; priceCents: number | null }>(); // by uniqueness key
  const acceptedIds = new Map<string, string>(); // product id -> first location
  const relationRefs = new Map<string, Normalized["relationRefs"]>(); // product id -> source references
  const products: Catalogue["products"] = [];
  const publisherNames = new Map<string, string>();
  const categoryNames = new Map<string, string>();
  const subcategories = new Map<string, Map<string, string>>();

  const invalid: ReportEntry[] = [];
  const warnings: ReportEntry[] = [];
  const duplicates: ImportReport["duplicates"] = [];
  const missing = { price: 0, images: 0, descriptions: 0, categories: 0, publishers: 0 };

  for (const rec of parsed.records) {
    for (const n of normalizeRecord(rec, ctx)) {
      const { product } = n;
      const location = n.location;
      const issues: Issue[] = [...n.issues, ...validateProduct(product)];
      const label = product.name || null;
      const has = (code: string) => issues.some((i) => i.code === code);

      if (has("category-missing")) missing.categories++;
      if (has("publisher-missing")) missing.publishers++;

      if (issues.some((i) => i.level === "error")) {
        invalid.push({ location, product: label, issues });
        continue;
      }

      // The same purchasable product twice, by its uniqueness key or by its source id.
      const prior = accepted.get(n.key) ?? [...accepted.values()].find((a) => a.id === product.id);
      if (prior) {
        duplicates.push({ location, product: product.name, duplicateOf: prior.location, samePrice: prior.priceCents === product.priceCents });
        continue;
      }

      accepted.set(n.key, { id: product.id, location, priceCents: product.priceCents });
      acceptedIds.set(product.id, location);
      relationRefs.set(product.id, n.relationRefs);
      products.push(product);
      if (has("price-missing")) missing.price++;
      if (has("description-missing")) missing.descriptions++;
      if (has("image-missing")) missing.images++;
      const kept = issues.filter((i) => i.level === "warning");
      if (kept.length) warnings.push({ location, product: product.name, issues: kept });

      if (n.names.publisher && product.publisher) publisherNames.set(product.publisher, publisherNames.get(product.publisher) ?? n.names.publisher);
      if (n.names.category && product.category) {
        categoryNames.set(product.category, categoryNames.get(product.category) ?? n.names.category);
        if (n.names.subcategory && product.subcategory) {
          const subs = subcategories.get(product.category) ?? new Map<string, string>();
          subs.set(product.subcategory, subs.get(product.subcategory) ?? n.names.subcategory);
          subcategories.set(product.category, subs);
        }
      }
    }
  }

  // Stable URLs: pin a slug to each product id the first time it is seen; never re-derive it from the name.
  const slugs = assignSlugs(products.map((p) => ({ id: p.id, desired: slugify(p.name) })), slugMap);
  for (const p of products) {
    const entry = slugs.map[p.id];
    p.slug = entry.slug;
    p.slugAliases = entry.aliases;
  }

  // Relations: the source refers to other products by its own id or sku; resolve to our ids.
  const bySourceRef = new Map<string, string>();
  for (const p of products) {
    if (p.source.id) bySourceRef.set(p.source.id, p.id);
    if (p.sku) bySourceRef.set(p.sku, p.id);
  }
  for (const p of products) {
    const refs = relationRefs.get(p.id)!;
    const dropped: string[] = [];
    for (const kind of ["related", "recommended", "bundles", "upgrades"] as const) {
      p.relations[kind] = [...new Set(refs[kind].flatMap((r) => {
        const id = bySourceRef.get(r);
        if (!id || id === p.id) {
          dropped.push(r);
          return [];
        }
        return [id];
      }))];
    }
    if (dropped.length) warnings.push({ location: acceptedIds.get(p.id)!, product: p.name, issues: [{ level: "warning", code: "relation-unresolved", message: `related product reference(s) not found in this import: ${dropped.join(", ")}` }] });
  }

  const count = (key: "publisher" | "category", slug: string) => products.filter((p) => p[key] === slug).length;
  const publishers: PublisherEntry[] = [...publisherNames]
    .map(([slug, name]) => ({ slug, name, productCount: count("publisher", slug) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const categories: CategoryEntry[] = [...categoryNames]
    .map(([slug, name]) => ({
      slug,
      name,
      subcategories: [...(subcategories.get(slug) ?? [])].map(([s, nm]) => ({ slug: s, name: nm })).sort((a, b) => a.name.localeCompare(b.name)),
      productCount: count("category", slug),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  products.sort((a, b) => a.slug.localeCompare(b.slug));

  const catalogue: Catalogue = { products, categories, publishers };
  const familySize = new Map<string, number>();
  for (const p of products) familySize.set(p.familyId, (familySize.get(p.familyId) ?? 0) + 1);

  // Dataset-level checks add warnings only here (errors cannot occur on freshly built data).
  for (const r of validateCatalogue(catalogue)) {
    const w = r.issues.filter((i) => i.level === "warning");
    if (w.length) warnings.push({ location: r.location, product: r.location, issues: w });
  }

  const images = products.flatMap((p) => p.images);
  const report: ImportReport = {
    generatedAt: new Date().toISOString(),
    source: { path: sourcePath, format, website: ctx.website },
    priceBasis: { basis: ctx.priceBasis, vatRateBps: ctx.priceBasis === "gross" ? (ctx.vatRateBps ?? null) : null },
    recordsDiscovered: parsed.records.length,
    recordsImported: products.length,
    recordsSkipped: invalid.length + duplicates.length,
    duplicates,
    invalid,
    parsingErrors: parsed.issues,
    missing,
    productsWithVariants: products.filter((p) => (familySize.get(p.familyId) ?? 0) > 1).length,
    productsWithGallery: products.filter((p) => p.images.filter((i) => i.role === "gallery").length > 0).length,
    categories: categories.length,
    subcategories: categories.reduce((s, c) => s + c.subcategories.length, 0),
    publishers: publishers.length,
    imagesCollected: images.length,
    imagesNeedingAuthorisation: products.filter((p) => p.images.some((i) => i.rights !== "authorized")).map((p) => p.slug),
    productsWithoutImages: products.filter((p) => p.images.length === 0).map((p) => p.slug),
    warnings,
  };
  return { catalogue, report, slugMap: slugs.map };
}

export function formatReport(r: ImportReport): string {
  const line = (k: string, v: string | number) => `  ${k.padEnd(34)}${v}`;
  return [
    `Catalogue import report  (${r.source.website}, ${r.source.format}: ${r.source.path})`,
    line("records discovered", r.recordsDiscovered),
    line("records imported", r.recordsImported),
    line("records skipped", r.recordsSkipped),
    line("  duplicates", r.duplicates.length),
    line("  invalid", r.invalid.length),
    line("parsing errors", r.parsingErrors.length),
    line("missing price", r.missing.price),
    line("missing images", r.missing.images),
    line("missing descriptions", r.missing.descriptions),
    line("missing category (rejected)", r.missing.categories),
    line("missing publisher (rejected)", r.missing.publishers),
    line("products in a variant family", r.productsWithVariants),
    line("price basis", r.priceBasis.basis === "gross" ? `gross, VAT ${(r.priceBasis.vatRateBps ?? 0) / 100}% removed` : "net (excl. VAT)"),
    line("products with gallery", r.productsWithGallery),
    line("categories / subcategories", `${r.categories} / ${r.subcategories}`),
    line("publishers", r.publishers),
    line("images collected", r.imagesCollected),
    line("products needing image sign-off", r.imagesNeedingAuthorisation.length),
  ].join("\n");
}

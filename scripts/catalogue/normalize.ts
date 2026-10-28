import { ALIASES, pick, toPropertyMap, type PropertyMap } from "./fields.ts";
import { availabilityFromQuantity, describeTerm, LOW_STOCK_THRESHOLD } from "../../src/lib/format.ts";
import type {
  AvailabilityStatus,
  CatalogueProduct,
  FieldMapping,
  ImageRef,
  Issue,
  LicenceKind,
  ParsedRecord,
  ProductRelations,
  RegionCode,
  VatClass,
} from "./types.ts";
import { asBool, asList, asString, asText, isEmpty, isHttpUrl, normKey, parsePrice, shortHash, slugify, stripHtml } from "./util.ts";

export interface NormalizeContext {
  website: string;
  /** Mark every image as cleared for reuse. Only set when the client confirmed the rights. */
  imagesAuthorized: boolean;
  mapping: FieldMapping;
  /**
   * Whether the source's prices exclude or include VAT. Required: the storefront adds VAT on top of
   * `priceCents`, so treating gross prices as net would overcharge. With "gross", `vatRateBps` is the
   * one rate used to derive the net price; the source's own figure is kept as `grossPriceCents`.
   */
  priceBasis: "net" | "gross";
  vatRateBps?: number;
  /** ISO timestamp stamped on every record as importedAt. Injected so runs are reproducible. */
  now: string;
}

export interface Normalized {
  product: CatalogueProduct;
  /** Display names for the derived directories; the product itself only keeps slugs. */
  names: { publisher: string | null; category: string | null; subcategory: string | null };
  /** Uniqueness key: publisher + name + edition + term + devices + users + region + platform. */
  key: string;
  /** Where the record came from (file#row); variants add "[variant n]". */
  location: string;
  /** Source ids / SKUs of related products, resolved to product ids by the pipeline. */
  relationRefs: Record<keyof ProductRelations, string[]>;
  issues: Issue[];
}

const warn = (code: string, message: string): Issue => ({ level: "warning", code, message });

// ---------- small interpreters (each returns null when the text does not say) ----------

export function parseTerm(text: string | null): { type: LicenceKind | null; months: number | null; known: boolean } {
  if (!text) return { type: null, months: null, known: false };
  if (/lifetime|perpetual|one[- ]?time|permanent|for ever|forever|unlimited (?:term|time|duration)/i.test(text)) {
    return { type: "perpetual", months: null, known: true };
  }
  const years = /(\d+(?:[.,]\d+)?)\s*(?:years?|yrs?|jahre?|jahr|ans?|anni|años?)\b/i.exec(text);
  if (years) return { type: "subscription", months: Math.round(parseFloat(years[1].replace(",", ".")) * 12), known: true };
  const months = /(\d+)\s*(?:months?|mos?|monate?|mois|mesi|meses)\b/i.exec(text);
  if (months) return { type: "subscription", months: Number(months[1]), known: true };
  if (/\b(?:annual|yearly)\b/i.test(text)) return { type: "subscription", months: 12, known: true };
  return { type: null, months: null, known: false };
}

export function parseLicenceKind(text: string | null): LicenceKind | null {
  if (!text) return null;
  if (/second[- ]?hand|pre[- ]?owned|refurbished|\bused\b/i.test(text)) return "second-hand";
  if (/subscri|abonnement|recurring/i.test(text)) return "subscription";
  if (/perpetual|lifetime|one[- ]?time|permanent/i.test(text)) return "perpetual";
  return null;
}

export function parseCount(v: unknown): number | "unlimited" | null {
  const s = asString(v);
  if (!s) return null;
  if (/unlimited|unbegrenzt|illimit/i.test(s)) return "unlimited";
  const n = /(\d+)/.exec(s);
  return n ? Number(n[1]) : null;
}

export function parseRegion(text: string | null): RegionCode | null {
  if (!text) return null;
  const t = text.trim();
  if (/\b(?:worldwide|global|world|ww)\b/i.test(t)) return "WW";
  if (/\bdach\b/i.test(t)) return "DACH";
  if (/\b(?:uk|united kingdom|great britain|gb)\b/i.test(t)) return "UK";
  if (/\b(?:us|usa|united states)\b/i.test(t)) return "US";
  if (/\b(?:apac|asia)/i.test(t)) return "APAC";
  if (/\b(?:eu|europe|european union|eea)\b/i.test(t)) return "EU";
  return null;
}

/**
 * Availability from the source's wording and/or a unit count. A count of 0 always means out of stock
 * (conservative when the two disagree). Anything the source does not say is "unknown", which the
 * storefront does not sell.
 */
export function parseAvailability(v: unknown, quantityCell?: unknown): { status: AvailabilityStatus; quantity: number | null; text: string | null } {
  const qRaw = asString(quantityCell);
  const numericOnly = typeof v === "number" || (typeof v === "string" && /^\s*\d+\s*$/.test(v));
  let quantity = qRaw && /^\d+$/.test(qRaw) ? Number(qRaw) : numericOnly ? Number(String(v).trim()) : null;
  if (typeof v === "boolean") return { status: v ? "in-stock" : "out-of-stock", quantity: null, text: null };
  const text = numericOnly ? null : asString(v);
  const t = text?.replace(/^https?:\/\/schema\.org\//i, "") ?? "";

  let status: AvailabilityStatus = "unknown";
  if (/out[ _-]?of[ _-]?stock|sold[ _-]?out|nicht verf/i.test(t)) status = "out-of-stock";
  else if (/discontinued|withdrawn|delisted|unavailable|not available|restricted|pre[ _-]?order|back[ _-]?order|coming soon/i.test(t)) status = "unavailable";
  else if (/low[ _-]?stock|limited/i.test(t)) status = "low-stock";
  else if (/in[ _-]?stock|available|instant|lieferbar|^yes$|^true$/i.test(t)) status = "in-stock";

  if (quantity !== null) {
    const fromQuantity = availabilityFromQuantity(quantity);
    if (status === "unknown") status = fromQuantity;
    else if (quantity === 0 && (status === "in-stock" || status === "low-stock")) status = "out-of-stock";
    else if (status === "in-stock" && quantity <= LOW_STOCK_THRESHOLD) status = "low-stock";
  }
  if (quantity === null && numericOnly) quantity = Number(String(v).trim());
  return { status, quantity, text };
}

export function parseVatClass(v: unknown): VatClass {
  const s = asString(v);
  if (!s) return "unknown";
  if (/standard|normal|full/i.test(s)) return "standard";
  if (/reduced|ermäßigt|ermaessigt/i.test(s)) return "reduced";
  if (/zero|exempt|^0(?:[.,]0+)?\s*%?$/i.test(s)) return "zero";
  return "unknown"; // a bare rate like "19" does not name a class
}

function parseSpecs(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (isEmpty(v)) return out;
  const put = (k: unknown, val: unknown) => {
    const key = asString(k);
    const value = asString(val);
    if (key && value) out[key] = value;
  };
  if (Array.isArray(v)) {
    for (const item of v) {
      if (item && typeof item === "object") {
        const o = item as Record<string, unknown>;
        put(o.name ?? o.key ?? o.label, o.value ?? o.text);
      } else if (typeof item === "string") {
        const [k, ...rest] = item.split(/:\s*/);
        put(k, rest.join(": "));
      }
    }
  } else if (typeof v === "object") {
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) put(k, val);
  } else {
    for (const line of String(v).split(/\r?\n|\|/)) {
      const [k, ...rest] = line.split(/:\s*/);
      put(k, rest.join(": "));
    }
  }
  return out;
}

const text = (v: unknown) => {
  const s = asText(v);
  return s && /<[a-z][^>]*>/i.test(s) ? asText(stripHtml(s)) : s;
};

const splitPath = (v: unknown): string[] => asList(Array.isArray(v) ? v[0] : v, /\s*(?:>|»|\/|\r?\n)\s*/).filter(Boolean);

/** Net price from a VAT-inclusive one, in integer cents. */
export const netFromGross = (grossCents: number, vatRateBps: number): number => Math.round((grossCents * 10_000) / (10_000 + vatRateBps));

// ---------- images ----------

function resolveImages(map: PropertyMap, ctx: NormalizeContext, base: string | null, issues: Issue[], name: string): ImageRef[] {
  const primaryRaw = pick(map, "image", ctx.mapping);
  const galleryRaw = pick(map, "gallery", ctx.mapping);
  const localRaw = asString(pick(map, "imageLocal", ctx.mapping));
  const alt = asString(pick(map, "imageAlt", ctx.mapping)) ?? null;
  const rightsRef = asString(pick(map, "imageRightsRef", ctx.mapping));
  const rightsCell = pick(map, "imageRights", ctx.mapping);
  const authorized = ctx.imagesAuthorized || (rightsCell !== undefined && asBool(rightsCell));
  const rights = authorized ? "authorized" : "unverified";
  const urls = (v: unknown) =>
    asList(Array.isArray(v) ? v.map((x) => (typeof x === "object" && x ? ((x as Record<string, unknown>).url ?? (x as Record<string, unknown>).contentUrl) : x)) : v, /[\n|;]|\s{2,}/);

  const refs: ImageRef[] = [];
  const seen = new Set<string>();
  const add = (raw: string, role: ImageRef["role"], local: string | null) => {
    let url: string | null = raw.startsWith("//") ? `https:${raw}` : raw;
    if (!isHttpUrl(url)) {
      try {
        url = base && isHttpUrl(base) ? new URL(url, base).href : null;
      } catch {
        url = null;
      }
    }
    if (!url) {
      issues.push(warn("image-url-invalid", `${name}: image "${raw}" is not an absolute http(s) URL; ignored`));
      return;
    }
    if (seen.has(url)) return;
    seen.add(url);
    refs.push({ url, localPath: local, alt, role, rights, rightsRef });
  };

  // schema.org gives one array for "image": first is primary, the rest are the gallery.
  urls(primaryRaw).forEach((u, i) => add(u, i === 0 ? "primary" : "gallery", i === 0 ? localRaw : null));
  urls(galleryRaw).forEach((u) => add(u, refs.length ? "gallery" : "primary", null));
  if (localRaw && !refs.length) {
    if (!localRaw.startsWith("/")) issues.push(warn("image-path-invalid", `${name}: local image path "${localRaw}" must start with "/" (under public/)`));
    else refs.push({ url: null, localPath: localRaw, alt, role: "primary", rights, rightsRef });
  }
  return refs;
}

// ---------- variants -> family members ----------

/** Fields a variant must state itself; inheriting them from the parent would be a guess. */
const VARIANT_OWN_FIELDS = [
  "sku", "sourceId", "familyId", "price", "listPrice", "salePrice", "subscriptionPrice", "discount", "availability", "quantity",
  "edition", "duration", "termMonths", "devices", "users", "variantLabel",
];

function variantItems(map: PropertyMap, ctx: NormalizeContext): Record<string, unknown>[] {
  let raw = pick(map, "variants", ctx.mapping);
  if (isEmpty(raw)) {
    const offers = map.get("offers");
    if (Array.isArray(offers) && offers.length > 1) raw = offers;
  }
  return Array.isArray(raw) ? raw.filter((x): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x)) : [];
}

function withoutFields(map: PropertyMap, fields: string[], ctx: NormalizeContext): PropertyMap {
  const drop = new Set<string>(["variants", "offers", "hasvariant"]);
  for (const f of fields) {
    for (const a of ALIASES[f] ?? []) drop.add(a);
    for (const a of ctx.mapping[f] ?? []) drop.add(normKey(a));
  }
  return new Map([...map].filter(([k]) => !drop.has(k)));
}

/**
 * One source record becomes one product, or - when it carries variants / several offers - one
 * product per variant, all sharing a familyId. Each variant has its own id, sku and slug.
 */
export function normalizeRecord(parsed: ParsedRecord, ctx: NormalizeContext): Normalized[] {
  const map = toPropertyMap(parsed.record);
  const items = variantItems(map, ctx);
  if (items.length === 0) return [normalizeMap(map, parsed.location, parsed.pageUrl, ctx, null)];

  const parentRef = asString(pick(map, "sourceId", ctx.mapping)) ?? asString(pick(map, "sku", ctx.mapping)) ?? `name:${slugify(asString(pick(map, "name", ctx.mapping)) ?? "")}`;
  const base = withoutFields(map, VARIANT_OWN_FIELDS, ctx);
  return items.map((item, i) => normalizeMap(new Map([...base, ...toPropertyMap(item)]), `${parsed.location}[variant ${i}]`, parsed.pageUrl, ctx, parentRef));
}

// ---------- one product ----------

function normalizeMap(map: PropertyMap, location: string, pageUrl: string | undefined, ctx: NormalizeContext, familyParent: string | null): Normalized {
  const issues: Issue[] = [];
  const get = (f: string) => pick(map, f, ctx.mapping);

  const name = asString(get("name")) ?? "";
  const label = name || location;

  // identity
  const url = asString(get("url")) ?? pageUrl ?? null;
  const sku = asString(get("sku"));
  const sourceId = asString(get("sourceId")) ?? (familyParent ? sku : null);

  // publisher / category
  const publisherName = asString(get("publisher"));
  const path = splitPath(get("category"));
  const categoryName = path[0] ?? null;
  const subcategoryName = asString(get("subcategory")) ?? path[1] ?? null;

  // pricing: every figure is converted to net (excluding VAT) cents
  const base = parsePrice(get("price"));
  const sale = parsePrice(get("salePrice"));
  const list = parsePrice(get("listPrice"));
  const useSale = sale.cents !== null && base.cents !== null && sale.cents < base.cents;
  const sourcePrice = useSale ? sale.cents : (base.cents ?? sale.cents);
  const sourceList = useSale ? base.cents : list.cents;
  const gross = ctx.priceBasis === "gross";
  const toNet = (c: number | null) => (c === null || !gross ? c : netFromGross(c, ctx.vatRateBps ?? 0));
  const priceCents = toNet(sourcePrice);
  const listPriceCents = toNet(sourceList);
  const rawPriceCell = asString(get("price"));
  if (rawPriceCell && sourcePrice === null) issues.push({ level: "error", code: "price-invalid", message: `price "${rawPriceCell}" could not be read` });
  const shownCurrency = asString(get("currency"))?.toUpperCase() ?? base.currency ?? sale.currency ?? list.currency;
  if (sourcePrice !== null || sourceList !== null) {
    if (!shownCurrency) issues.push(warn("currency-assumed", "source gives no currency; EUR assumed"));
    else if (shownCurrency !== "EUR") issues.push({ level: "error", code: "currency-unsupported", message: `currency ${shownCurrency} is not EUR; no conversion is performed` });
  }
  const vatClass = parseVatClass(get("vatClass"));
  const discountRaw = asString(get("discount"));
  const discountN = discountRaw ? Number(discountRaw.replace(/[^\d.,]/g, "").replace(",", ".")) : NaN;
  const discountPercent = discountRaw && /%/.test(discountRaw) && Number.isFinite(discountN) ? Math.round(discountN) : null;

  // licence
  const typeRaw = asString(get("licenceType"));
  const edition = asString(get("edition"));
  let termRaw = asString(get("duration"));
  const monthsCell = get("termMonths");
  let term = parseTerm(termRaw);
  if (!isEmpty(monthsCell) && Number.isInteger(Number(monthsCell)) && Number(monthsCell) > 0) {
    term = { type: "subscription", months: Number(monthsCell), known: true };
    termRaw ??= `${Number(monthsCell)} months`;
  }
  let devices = parseCount(get("devices"));
  const usersN = parseCount(get("users"));
  const users = usersN === "unlimited" ? null : usersN;
  // Fall back to explicit tokens in the product name, flagged so a person can review them.
  if (!term.known && !typeRaw) {
    const fromName = parseTerm([edition, name].filter(Boolean).join(" "));
    if (fromName.known) {
      term = fromName;
      termRaw = fromName.months === null ? "lifetime" : `${fromName.months} months`;
      issues.push(warn("licence-inferred-from-name", "licence term read from the product name; no licence/duration field in the source"));
    }
  }
  if (devices === null) {
    const m = /(\d+)\s*(?:pcs?|devices?|computers?|macs?)\b/i.exec(name);
    if (m) {
      devices = Number(m[1]);
      issues.push(warn("devices-inferred-from-name", "device count read from the product name; no devices field in the source"));
    }
  }
  const kind = parseLicenceKind([typeRaw, ...asList(get("badges"))].filter(Boolean).join(" ")) ?? (term.known ? term.type : null);
  if (!kind) issues.push(warn("licence-unresolved", "licence type could not be determined from the source"));
  else if (kind === "subscription" && term.months === null) issues.push(warn("term-missing", "subscription without a readable term"));

  // platform / region
  const osList = asList(get("platform"), /\r?\n|\||,|;|\//);
  const platformRaw = asString(get("platform"));
  const regionRaw = asString(get("region"));
  const regionCode = parseRegion(regionRaw);
  if (regionRaw && !regionCode) issues.push(warn("region-unmapped", `region "${regionRaw}" does not map to a storefront region; raw value kept`));
  if (!regionRaw) issues.push(warn("region-missing", "no region in the source"));

  const avail = parseAvailability(get("availability"), get("quantity"));
  if (avail.status === "unknown") issues.push(warn("availability-unknown", "availability not stated; the storefront will not sell it"));

  const description = text(get("description"));
  const reqList = (v: unknown) => asList(typeof v === "string" ? text(v) : v);
  const listOf = (f: string) => asList(typeof get(f) === "string" ? text(get(f)) : get(f));

  const badges = new Set(asList(get("badges"), /\r?\n|\||,|;/));
  if (asBool(get("featured"))) badges.add("Featured");
  if (asBool(get("bestseller"))) badges.add("Bestseller");
  if (asBool(get("onSale")) || (priceCents !== null && listPriceCents !== null && listPriceCents > priceCents && discountPercent !== null)) badges.add("Sale");

  const images = resolveImages(map, ctx, url, issues, label);

  const publisherSlug = publisherName ? slugify(publisherName) : null;
  const categorySlug = categoryName ? slugify(categoryName) : null;
  const subcategorySlug = subcategoryName ? slugify(subcategoryName) : null;

  const key = [
    publisherSlug ?? "",
    slugify(name),
    slugify(edition ?? ""),
    term.known ? (term.months ?? "perpetual") : "",
    devices ?? "",
    users ?? "",
    regionCode ?? slugify(regionRaw ?? ""),
    [...osList.map(slugify)].sort().join("+"),
  ].join("|");

  const id = `prd_${shortHash(sourceId ? `${ctx.website}|id|${sourceId}` : `${ctx.website}|key|${key}`)}`;
  const familyRaw = asString(get("familyId")) ?? familyParent;
  const familyId = familyRaw ? `fam_${shortHash(`${ctx.website}|family|${familyRaw}`)}` : id;

  // A label only for family members; built from facts the record states, never invented.
  const termText = term.known ? (term.months === null ? "Lifetime" : describeTerm(term.months, "subscription")) : null;
  const devicesText = devices === null ? null : devices === "unlimited" ? "Unlimited devices" : `${devices} ${devices === 1 ? "device" : "devices"}`;
  const variantLabel = asString(get("variantLabel")) ?? (familyRaw ? ([edition, devicesText, termText].filter(Boolean).join(" · ") || null) : null);

  const refs = (f: string) => asList(get(f), /\r?\n|\||,|;/);
  const relationRefs = { related: refs("related"), recommended: refs("recommended"), bundles: refs("bundles"), upgrades: refs("upgrades") };

  const product: CatalogueProduct = {
    id,
    familyId,
    slug: slugify(name), // provisional; the pipeline pins the final slug through the slug map
    slugAliases: [],
    name,
    variantLabel,
    sku,
    productType: asString(get("productType")),
    publisher: publisherSlug,
    category: categorySlug,
    subcategory: categorySlug ? subcategorySlug : null,
    priceCents,
    listPriceCents,
    grossPriceCents: gross ? sourcePrice : null,
    vatClass,
    discountPercent,
    subscriptionPriceCents: toNet(parsePrice(get("subscriptionPrice")).cents),
    currency: "EUR",
    priceLabel: asString(get("priceLabel")),
    shortDescription: text(get("shortDescription")),
    description,
    features: listOf("features"),
    included: listOf("included"),
    specifications: parseSpecs(get("specifications") ?? map.get("additionalproperty")),
    requirements: {
      general: reqList(get("requirements")),
      minimum: reqList(get("minRequirements")),
      recommended: reqList(get("recRequirements")),
    },
    importantNotes: reqList(get("notes")),
    activation: text(get("activation")),
    licence: { type: kind, typeRaw, edition, version: asString(get("version")), termMonths: term.months, termRaw, devices, users },
    platform: { os: osList, architecture: asString(get("architecture")), raw: platformRaw },
    region: { code: regionCode, raw: regionRaw, languages: asList(get("language"), /\r?\n|\||,|;/) },
    availability: { status: avail.status, quantity: avail.quantity, text: avail.text, delivery: text(get("delivery")) },
    images,
    badges: [...badges],
    relations: { related: [], recommended: [], bundles: [], upgrades: [] },
    source: { website: ctx.website, url, id: sourceId, importedAt: ctx.now },
  };

  return {
    product,
    names: { publisher: publisherName, category: categoryName, subcategory: categorySlug ? subcategoryName : null },
    key,
    relationRefs,
    location,
    issues,
  };
}

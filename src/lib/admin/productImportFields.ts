// The columns of the bulk product import, shared by the server (which validates) and the admin form (which shows the
// mapping). Pure data and pure functions: no server import, so browser code may use it.

export type ProductField =
  | "name" | "slug" | "publisher" | "category" | "subcategory" | "variantLabel" | "sku" | "shortDescription" | "description"
  | "platforms" | "licenceType" | "termMonths" | "region" | "sellingPrice" | "listPrice" | "currency" | "taxInclusive" | "imageUrl" | "imageAlt";

export interface FieldSpec {
  field: ProductField;
  /** The header used in the downloadable template. */
  column: string;
  label: string;
  required: boolean;
  hint: string;
  /** Normalised header names that map to this field automatically. Nothing else is ever guessed. */
  aliases: string[];
}

export const PRODUCT_FIELDS: readonly FieldSpec[] = [
  { field: "name", column: "name", label: "Name", required: true, hint: "Up to 160 characters.", aliases: ["name", "product", "product_name", "title"] },
  { field: "slug", column: "slug", label: "Slug", required: true, hint: "Lower-case letters, digits and single hyphens. It cannot be changed later.", aliases: ["slug", "url_slug", "handle"] },
  { field: "publisher", column: "publisher", label: "Publisher", required: true, hint: "An existing publisher's slug or exact name.", aliases: ["publisher", "brand", "vendor", "manufacturer"] },
  { field: "category", column: "category", label: "Category", required: true, hint: "An existing category's slug or exact name.", aliases: ["category", "product_category"] },
  { field: "subcategory", column: "subcategory", label: "Subcategory", required: false, hint: "A subcategory of that category (slug or exact name).", aliases: ["subcategory", "sub_category"] },
  { field: "variantLabel", column: "variant_label", label: "Edition / variant label", required: false, hint: "Up to 120 characters.", aliases: ["variant_label", "variant", "edition", "edition_label"] },
  { field: "sku", column: "sku", label: "SKU", required: false, hint: "Letters, digits and . _ - / up to 64 characters. Must be unique.", aliases: ["sku", "product_sku", "item_number"] },
  { field: "shortDescription", column: "short_description", label: "Short description", required: false, hint: "Up to 300 characters.", aliases: ["short_description", "summary", "short_desc"] },
  { field: "description", column: "description", label: "Description", required: false, hint: "Up to 5,000 characters.", aliases: ["description", "long_description", "details"] },
  { field: "platforms", column: "platforms", label: "Platforms", required: false, hint: "Separated by ; or | (for example Windows;macOS). Up to 10.", aliases: ["platforms", "platform", "os"] },
  { field: "licenceType", column: "licence_type", label: "Licence type", required: false, hint: "perpetual, subscription or second_hand.", aliases: ["licence_type", "license_type", "licence", "license", "type"] },
  { field: "termMonths", column: "term_months", label: "Term (months)", required: false, hint: "A whole number from 1 to 600.", aliases: ["term_months", "term", "duration_months", "months"] },
  { field: "region", column: "region", label: "Region", required: false, hint: "EU, DACH, UK, US, APAC or WW.", aliases: ["region", "market"] },
  { field: "sellingPrice", column: "selling_price", label: "Selling price", required: false, hint: "What LicenseHub charges, such as 49.90. Needs a currency, and the pricing permission.", aliases: ["selling_price", "price", "sale_price"] },
  { field: "listPrice", column: "list_price", label: "List price", required: false, hint: "The price shown struck through. Above the selling price.", aliases: ["list_price", "compare_at_price", "rrp"] },
  { field: "currency", column: "currency", label: "Currency", required: false, hint: "A three-letter code such as EUR.", aliases: ["currency", "currency_code"] },
  { field: "taxInclusive", column: "tax_inclusive", label: "Prices include tax", required: false, hint: "true or false (default false).", aliases: ["tax_inclusive", "price_includes_tax", "tax_included"] },
  { field: "imageUrl", column: "image_url", label: "Image URL", required: false, hint: "https only. Stored as an unverified reference: it is never shown on the storefront until its rights are recorded.", aliases: ["image_url", "image", "image_link"] },
  { field: "imageAlt", column: "image_alt", label: "Image description", required: false, hint: "Up to 200 characters.", aliases: ["image_alt", "image_description", "alt_text"] },
];

export const normaliseHeader = (h: string): string => h.normalize("NFKC").trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_+|_+$/g, "");

export interface Suggestion {
  mapping: Partial<Record<ProductField, string>>;
  /** Source columns that were not mapped to anything: they are ignored, and the form says so. */
  ignored: string[];
  /** Why an automatic mapping could not be made. Never empty when something is ambiguous. */
  problems: string[];
}

/**
 * Maps a header to a field only when its normalised name equals the field's column or one of its aliases. Two headers that
 * claim the same field, or one name appearing twice, are reported instead of picked between.
 */
export function suggestMapping(headers: readonly string[]): Suggestion {
  const mapping: Partial<Record<ProductField, string>> = {};
  const problems: string[] = [];
  const ignored: string[] = [];
  const seen = new Map<string, string>();
  for (const h of headers) {
    const key = normaliseHeader(h);
    if (key === "") continue;
    const earlier = seen.get(key);
    if (earlier !== undefined) problems.push(`The columns "${earlier}" and "${h}" have the same name once spaces and capitals are ignored. Rename one of them.`);
    else seen.set(key, h);
  }
  for (const h of headers) {
    const key = normaliseHeader(h);
    if (h.trim() === "") continue;
    if (key === "") { ignored.push(h); continue; }
    const spec =PRODUCT_FIELDS.find((f) => f.column === key || f.aliases.includes(key));
    if (!spec) { ignored.push(h); continue; }
    const taken = mapping[spec.field];
    if (taken !== undefined && taken !== h) problems.push(`The columns "${taken}" and "${h}" both look like "${spec.label}". Choose which one to use.`);
    else mapping[spec.field] = h;
  }
  return { mapping, ignored, problems };
}

/** The header row and two obviously synthetic example rows, for the downloadable template. */
export function templateCsv(): string {
  const header = PRODUCT_FIELDS.map((f) => f.column).join(",");
  const row = (v: Record<string, string>) => PRODUCT_FIELDS.map((f) => `"${(v[f.column] ?? "").replace(/"/g, '""')}"`).join(",");
  return [
    header,
    row({ name: "Example Office Suite 2026", slug: "example-office-suite-2026", publisher: "example-publisher", category: "productivity", variant_label: "1 device", sku: "EXAMPLE-OFFICE-2026-1", short_description: "An example row: replace it.", platforms: "Windows;macOS", licence_type: "perpetual", region: "EU", selling_price: "49.90", list_price: "79.90", currency: "EUR", tax_inclusive: "false" }),
    row({ name: "Example Antivirus 2026", slug: "example-antivirus-2026", publisher: "example-publisher", category: "security", licence_type: "subscription", term_months: "12", region: "WW" }),
  ].join("\r\n") + "\r\n";
}

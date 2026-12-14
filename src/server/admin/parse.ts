// Strict parsers for admin request bodies and list filters. Unknown keys are refused by name (a client that sends
// `price`, `origin`, `role` or `total` to an endpoint that does not take it gets an error, not a silent drop), values
// are bounded, and nothing returned by a parser contains a field the server owns.

import { PRODUCT_STATUSES, CATALOGUE_ORIGINS, ORDER_STATUSES, PAYMENT_STATUSES, FULFILMENT_STATUSES, LICENCE_STATUSES, type ProductStatus } from "../commerce/status";
import { normalizeEmail, validateName } from "../auth/policy";
import { isId, isRecord, ok, fail, unknownKeys, type Result } from "../commerce/validation";
import type { Availability, PriceState } from "../commerce/variant";
import type { MappingStatus, SupplierType } from "../commerce/supplier";
import { isCents, isCurrency } from "../commerce/money";
import { parseExpiry } from "./licenceImport";
import { MAX_PRICE_CENTS, parsePriceInput, type PriceInput } from "./rules";
import { dateParam, idParam, one, oneOf, parsePage, searchText, sortDir, type SearchInput } from "./paging";
import type { ProductFilter, ProductPatch, ProductSort } from "../repositories/adminCatalogue";
import { PRODUCT_SORTS } from "../repositories/adminCatalogue";
import type { OrderFilter } from "../repositories/adminCommerce";

// ---------- small building blocks ----------

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SKU_RE = /^[A-Za-z0-9][A-Za-z0-9._\-/]{0,63}$/;
const NO_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

type Errors = string[];

function text(body: Record<string, unknown>, key: string, errors: Errors, o: { min?: number; max: number; required?: boolean }): string | undefined {
  const v = body[key];
  if (v === undefined) {
    if (o.required) errors.push(`${key} is required`);
    return undefined;
  }
  if (typeof v !== "string") {
    errors.push(`${key} must be text`);
    return undefined;
  }
  const s = v.normalize("NFC").trim();
  if (s.length < (o.min ?? 1) || s.length > o.max || NO_CONTROL.test(s)) {
    errors.push(`${key} must be ${o.min ?? 1} to ${o.max} characters`);
    return undefined;
  }
  return s;
}

/** Optional text where null or an empty string means "none". Undefined means "not provided". */
function nullableText(body: Record<string, unknown>, key: string, errors: Errors, max: number): string | null | undefined {
  const v = body[key];
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  return text(body, key, errors, { max, required: true }) ?? undefined;
}

function slug(body: Record<string, unknown>, errors: Errors): string | undefined {
  const s = text(body, "slug", errors, { min: 2, max: 80, required: true });
  if (s !== undefined && !SLUG_RE.test(s)) {
    errors.push("slug may only contain lower-case letters, digits and single hyphens");
    return undefined;
  }
  return s;
}

function id(body: Record<string, unknown>, key: string, errors: Errors, required: boolean): string | undefined {
  const v = body[key];
  if (v === undefined) {
    if (required) errors.push(`${key} is required`);
    return undefined;
  }
  if (!isId(v)) {
    errors.push(`${key} is not a valid id`);
    return undefined;
  }
  return v;
}

const oneOfValue = <T extends string>(v: unknown, allowed: readonly T[]): v is T => typeof v === "string" && (allowed as readonly string[]).includes(v);

function finish<T extends object>(errors: Errors, value: T, requireChange = false): Result<T> {
  if (errors.length) return fail(...errors);
  if (requireChange && Object.values(value).every((v) => v === undefined)) return fail("nothing to change");
  return ok(value);
}

const asRecord = (body: unknown): Result<Record<string, unknown>> => (isRecord(body) ? ok(body) : fail("body must be a JSON object"));

// ---------- bodies ----------

export const AVAILABILITIES = ["in_stock", "low_stock", "out_of_stock", "unavailable", "unknown"] as const satisfies readonly Availability[];
export const SUPPLIER_TYPES = ["publisher", "distributor", "supplier", "internal"] as const satisfies readonly SupplierType[];
export const MAPPING_STATUSES = ["unmapped", "mapped", "rejected"] as const satisfies readonly MappingStatus[];
const LICENCE_TYPES = ["subscription", "perpetual", "second_hand"] as const;
const TAX_CLASSES = ["standard", "reduced", "zero", "exempt", "unknown"] as const;
export const REGIONS = ["EU", "DACH", "UK", "US", "APAC", "WW"] as const;

export function parseNamed(body: unknown, mode: "create" | "update"): Result<{ slug?: string; name?: string; description?: string | null }> {
  const r = asRecord(body);
  if (!r.ok) return r;
  const b = r.value;
  const errors = unknownKeys(b, mode === "create" ? ["slug", "name", "description"] : ["name", "description"]);
  const value = {
    ...(mode === "create" ? { slug: slug(b, errors) } : {}),
    name: text(b, "name", errors, { max: 120, required: mode === "create" }),
    description: nullableText(b, "description", errors, 2000),
  };
  if (mode === "create" && errors.length === 0) return ok({ ...value, description: value.description ?? null });
  return finish(errors, value, mode === "update");
}

export function parseSubcategory(body: unknown, mode: "create" | "update"): Result<{ categoryId?: string; slug?: string; name?: string }> {
  const r = asRecord(body);
  if (!r.ok) return r;
  const b = r.value;
  const errors = unknownKeys(b, mode === "create" ? ["categoryId", "slug", "name"] : ["name"]);
  const value = { ...(mode === "create" ? { categoryId: id(b, "categoryId", errors, true), slug: slug(b, errors) } : {}), name: text(b, "name", errors, { max: 120, required: true }) };
  return finish(errors, value);
}

export function parseFamilyUpdate(body: unknown): Result<{ publisherId?: string; categoryId?: string; subcategoryId?: string | null }> {
  const r = asRecord(body);
  if (!r.ok) return r;
  const b = r.value;
  const errors = unknownKeys(b, ["publisherId", "categoryId", "subcategoryId"]);
  let subcategoryId: string | null | undefined;
  if (b.subcategoryId === null) subcategoryId = null;
  else subcategoryId = id(b, "subcategoryId", errors, false);
  return finish(errors, { publisherId: id(b, "publisherId", errors, false), categoryId: id(b, "categoryId", errors, false), subcategoryId }, true);
}

function stringList(b: Record<string, unknown>, key: string, errors: Errors, o: { maxItems: number; maxLength: number }): string[] | undefined {
  const v = b[key];
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length > o.maxItems || v.some((x) => typeof x !== "string" || !x.trim() || x.length > o.maxLength || NO_CONTROL.test(x))) {
    errors.push(`${key} must be a list of up to ${o.maxItems} non-empty texts of at most ${o.maxLength} characters`);
    return undefined;
  }
  return [...new Set(v.map((x: string) => x.normalize("NFC").trim()))];
}

function nullableInt(b: Record<string, unknown>, key: string, errors: Errors, max: number): number | null | undefined {
  const v = b[key];
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0 || v > max) {
    errors.push(`${key} must be a whole number from 0 to ${max}, or empty when not stated`);
    return undefined;
  }
  return v;
}

/**
 * The editable fields of a product. Deliberately absent: id, slug, origin, prices, availability, stock, source,
 * images, supplier links. Those are owned by other workflows (or by the server) and are refused by name here.
 */
export function parseProductPatch(body: unknown): Result<ProductPatch> {
  const r = asRecord(body);
  if (!r.ok) return r;
  const b = r.value;
  const errors = unknownKeys(b, ["name", "variantLabel", "sku", "shortDescription", "description", "features", "platforms", "licenceType", "termMonths", "devices", "devicesUnlimited", "users", "region", "taxClass", "bestSeller", "lowStockThreshold", "status"]);
  const patch: ProductPatch = {};
  const set = <K extends keyof ProductPatch>(k: K, v: ProductPatch[K] | undefined) => {
    if (v !== undefined) patch[k] = v;
  };
  set("name", text(b, "name", errors, { max: 200 }));
  set("variantLabel", nullableText(b, "variantLabel", errors, 120));
  set("shortDescription", nullableText(b, "shortDescription", errors, 500));
  set("description", nullableText(b, "description", errors, 8000));
  set("features", stringList(b, "features", errors, { maxItems: 40, maxLength: 300 }));
  set("platforms", stringList(b, "platforms", errors, { maxItems: 20, maxLength: 60 }));
  if (b.sku !== undefined) {
    if (b.sku === null || b.sku === "") patch.sku = null;
    else if (typeof b.sku === "string" && SKU_RE.test(b.sku.trim())) patch.sku = b.sku.trim();
    else errors.push("sku may contain letters, digits and . _ - / (up to 64 characters), or be empty when none is assigned");
  }
  if (b.licenceType !== undefined) {
    if (b.licenceType === null) patch.licenceType = null;
    else if (oneOfValue(b.licenceType, LICENCE_TYPES)) patch.licenceType = b.licenceType;
    else errors.push("licenceType must be subscription, perpetual, second_hand, or empty when not stated");
  }
  if (b.region !== undefined) {
    if (b.region === null) patch.region = null;
    else if (oneOfValue(b.region, REGIONS)) patch.region = b.region;
    else errors.push(`region must be one of ${REGIONS.join(", ")}, or empty when not stated`);
  }
  if (b.taxClass !== undefined) {
    if (oneOfValue(b.taxClass, TAX_CLASSES)) patch.taxClass = b.taxClass;
    else errors.push(`taxClass must be one of ${TAX_CLASSES.join(", ")}`);
  }
  set("termMonths", nullableInt(b, "termMonths", errors, 1200));
  set("devices", nullableInt(b, "devices", errors, 100_000));
  set("users", nullableInt(b, "users", errors, 1_000_000));
  set("lowStockThreshold", nullableInt(b, "lowStockThreshold", errors, 1_000_000));
  if (b.devicesUnlimited !== undefined) {
    if (typeof b.devicesUnlimited === "boolean") patch.devicesUnlimited = b.devicesUnlimited;
    else errors.push("devicesUnlimited must be true or false");
  }
  if (patch.devicesUnlimited === true) {
    if (patch.devices != null) errors.push("devices must be empty when the number of devices is unlimited");
    patch.devices = null;
  }
  if (b.bestSeller !== undefined) {
    if (typeof b.bestSeller === "boolean") patch.bestSeller = b.bestSeller;
    else errors.push("bestSeller must be true or false");
  }
  if (b.status !== undefined) {
    if (oneOfValue(b.status, PRODUCT_STATUSES)) patch.status = b.status;
    else errors.push(`status must be one of ${PRODUCT_STATUSES.join(", ")}`);
  }
  return finish(errors, patch, true);
}

export function parsePrice(body: unknown): Result<PriceInput> {
  const r = asRecord(body);
  if (!r.ok) return r;
  const errors = unknownKeys(r.value, ["currency", "referencePriceCents", "sellingPriceCents", "listPriceCents", "taxInclusive"]);
  const price = parsePriceInput(r.value);
  if (!price.ok) errors.push(...price.errors);
  return errors.length || !price.ok ? fail(...errors) : price;
}

export function parseAvailability(body: unknown): Result<{ availability: Availability }> {
  const r = asRecord(body);
  if (!r.ok) return r;
  const errors = unknownKeys(r.value, ["availability"]);
  if (!oneOfValue(r.value.availability, AVAILABILITIES)) errors.push(`availability must be one of ${AVAILABILITIES.join(", ")}`);
  return errors.length ? fail(...errors) : ok({ availability: r.value.availability as Availability });
}

export function parseSupplierCreate(body: unknown): Result<{ slug: string; name: string; type: SupplierType }> {
  const r = asRecord(body);
  if (!r.ok) return r;
  const b = r.value;
  const errors = unknownKeys(b, ["slug", "name", "type"]);
  const s = slug(b, errors);
  const name = text(b, "name", errors, { max: 120, required: true });
  if (!oneOfValue(b.type, SUPPLIER_TYPES)) errors.push(`type must be one of ${SUPPLIER_TYPES.join(", ")}`);
  return errors.length || !s || !name ? fail(...errors) : ok({ slug: s, name, type: b.type as SupplierType });
}

export function parseSupplierUpdate(body: unknown): Result<{ name?: string; type?: SupplierType; active?: boolean; agreementConfirmed?: boolean }> {
  const r = asRecord(body);
  if (!r.ok) return r;
  const b = r.value;
  const errors = unknownKeys(b, ["name", "type", "active", "agreementConfirmed", "attestation"]);
  const value: { name?: string; type?: SupplierType; active?: boolean; agreementConfirmed?: boolean } = {};
  const name = text(b, "name", errors, { max: 120 });
  if (name !== undefined) value.name = name;
  if (b.type !== undefined) {
    if (oneOfValue(b.type, SUPPLIER_TYPES)) value.type = b.type;
    else errors.push(`type must be one of ${SUPPLIER_TYPES.join(", ")}`);
  }
  if (b.active !== undefined) {
    if (typeof b.active === "boolean") value.active = b.active;
    else errors.push("active must be true or false");
  }
  if (b.agreementConfirmed !== undefined) {
    if (typeof b.agreementConfirmed !== "boolean") errors.push("agreementConfirmed must be true or false");
    else {
      value.agreementConfirmed = b.agreementConfirmed;
      // Saying that a resale agreement exists is an attestation: it has to be made on purpose, in words.
      if (b.agreementConfirmed && b.attestation !== true) errors.push("confirming an agreement needs attestation: true (you confirm the signed resale agreement is on file)");
    }
  }
  return finish(errors, value, true);
}

export function parseMappingCreate(body: unknown): Result<{ supplierId: string; supplierSku: string; supplierName: string | null; variantId: string | null; mappingStatus: MappingStatus }> {
  const r = asRecord(body);
  if (!r.ok) return r;
  const b = r.value;
  const errors = unknownKeys(b, ["supplierId", "supplierSku", "supplierName", "variantId", "mappingStatus"]);
  const supplierId = id(b, "supplierId", errors, true);
  const supplierSku = text(b, "supplierSku", errors, { max: 120, required: true });
  const supplierName = nullableText(b, "supplierName", errors, 200);
  const variantId = b.variantId === null ? null : id(b, "variantId", errors, false);
  if (!oneOfValue(b.mappingStatus, MAPPING_STATUSES)) errors.push(`mappingStatus must be one of ${MAPPING_STATUSES.join(", ")}`);
  if (errors.length || !supplierId || !supplierSku) return fail(...errors);
  return ok({ supplierId, supplierSku, supplierName: supplierName ?? null, variantId: variantId ?? null, mappingStatus: b.mappingStatus as MappingStatus });
}

export function parseMappingUpdate(body: unknown): Result<{ supplierName?: string | null; variantId?: string | null; mappingStatus?: MappingStatus }> {
  const r = asRecord(body);
  if (!r.ok) return r;
  const b = r.value;
  const errors = unknownKeys(b, ["supplierName", "variantId", "mappingStatus"]);
  const value: { supplierName?: string | null; variantId?: string | null; mappingStatus?: MappingStatus } = {};
  const supplierName = nullableText(b, "supplierName", errors, 200);
  if (supplierName !== undefined) value.supplierName = supplierName;
  if (b.variantId === null) value.variantId = null;
  else {
    const v = id(b, "variantId", errors, false);
    if (v !== undefined) value.variantId = v;
  }
  if (b.mappingStatus !== undefined) {
    if (oneOfValue(b.mappingStatus, MAPPING_STATUSES)) value.mappingStatus = b.mappingStatus;
    else errors.push(`mappingStatus must be one of ${MAPPING_STATUSES.join(", ")}`);
  }
  return finish(errors, value, true);
}

export function parseCost(body: unknown): Result<{ costCents: number; currency: string }> {
  const r = asRecord(body);
  if (!r.ok) return r;
  const errors = unknownKeys(r.value, ["costCents", "currency"]);
  if (!isCents(r.value.costCents) || r.value.costCents > MAX_PRICE_CENTS) errors.push(`costCents must be a whole number of cents from 0 to ${MAX_PRICE_CENTS}`);
  if (!isCurrency(r.value.currency)) errors.push("currency must be a three-letter ISO 4217 code in capitals");
  return errors.length ? fail(...errors) : ok({ costCents: r.value.costCents as number, currency: r.value.currency as string });
}

export function parseCustomerStatus(body: unknown): Result<{ status: "active" | "suspended" }> {
  const r = asRecord(body);
  if (!r.ok) return r;
  const errors = unknownKeys(r.value, ["status"]);
  if (r.value.status !== "active" && r.value.status !== "suspended") errors.push("status must be active or suspended");
  return errors.length ? fail(...errors) : ok({ status: r.value.status as "active" | "suspended" });
}

export function parseAdminUserChange(body: unknown): Result<{ role?: "admin" | "super_admin"; status?: "active" | "disabled" }> {
  const r = asRecord(body);
  if (!r.ok) return r;
  const errors = unknownKeys(r.value, ["role", "status"]);
  const value: { role?: "admin" | "super_admin"; status?: "active" | "disabled" } = {};
  if (r.value.role !== undefined) {
    if (r.value.role === "admin" || r.value.role === "super_admin") value.role = r.value.role;
    else errors.push("role must be admin or super_admin");
  }
  if (r.value.status !== undefined) {
    if (r.value.status === "active" || r.value.status === "disabled") value.status = r.value.status;
    else errors.push("status must be active or disabled");
  }
  return finish(errors, value, true);
}

// ---------- list filters (query string) ----------

export interface SortSpec<S extends string> {
  sort: S;
  dir: "asc" | "desc";
}

export function productFilter(sp: SearchInput): ProductFilter {
  return {
    q: searchText(sp),
    publisherId: idParam(sp, "publisher"),
    categoryId: idParam(sp, "category"),
    subcategoryId: idParam(sp, "subcategory"),
    familyId: idParam(sp, "family"),
    status: oneOf(sp, "status", PRODUCT_STATUSES) as ProductStatus | undefined,
    origin: oneOf(sp, "origin", CATALOGUE_ORIGINS),
    priceState: oneOf(sp, "price", ["priced", "reference-only", "unpriced"] as const) as PriceState | undefined,
    availability: oneOf(sp, "availability", AVAILABILITIES),
  };
}

export const productSort = (sp: SearchInput): SortSpec<ProductSort> => ({ sort: oneOf(sp, "sort", PRODUCT_SORTS) ?? "name", dir: sortDir(sp, "asc") });

export function orderFilter(sp: SearchInput): OrderFilter {
  return {
    q: searchText(sp),
    status: oneOf(sp, "status", ORDER_STATUSES),
    paymentStatus: oneOf(sp, "payment", PAYMENT_STATUSES),
    fulfilmentStatus: oneOf(sp, "fulfilment", FULFILMENT_STATUSES),
  };
}

export const licenceStatusParam = (sp: SearchInput) => oneOf(sp, "status", LICENCE_STATUSES);
export const paymentStatusParam = (sp: SearchInput) => oneOf(sp, "status", PAYMENT_STATUSES);

export const pageOf = parsePage;
export { dateParam, idParam, one, oneOf, searchText, sortDir };

// ---------- licence import ----------

export interface LicenceImportBody {
  mode: "preview" | "commit";
  format: "csv" | "txt" | "xlsx";
  /** CSV / TXT text. Empty for xlsx. */
  content: string;
  /** XLSX bytes, base64. */
  contentBase64?: string;
  /** SKU, slug or name. Required for TXT; for CSV it fills in rows that have no product column. */
  product?: string;
  /** Commit only: the admin has seen that some rows will be skipped and accepts that. */
  acceptSkipped: boolean;
  /** Provenance of the batch, recorded on commit. Cost per key and its currency are given together or not at all. */
  purchaseReference?: string;
  acquisitionCostCents?: number;
  currency?: string;
  sourceName?: string;
}

export function parseLicenceImport(body: unknown): Result<LicenceImportBody> {
  const r = asRecord(body);
  if (!r.ok) return r;
  const b = r.value;
  const errors = unknownKeys(b, ["mode", "format", "content", "contentBase64", "product", "acceptSkipped", "purchaseReference", "acquisitionCostCents", "currency", "sourceName"]);
  if (!oneOfValue(b.mode, ["preview", "commit"] as const)) errors.push("mode must be preview or commit");
  if (!oneOfValue(b.format, ["csv", "txt", "xlsx"] as const)) errors.push("format must be csv, txt or xlsx");
  let contentBase64: string | undefined;
  if (b.format === "xlsx") {
    if (typeof b.contentBase64 !== "string" || b.contentBase64 === "") errors.push("contentBase64 is required");
    else if (b.contentBase64.length > 2_900_000) errors.push("the file is too large");
    else if (b.contentBase64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b.contentBase64)) errors.push("contentBase64 must be base64");
    else contentBase64 = b.contentBase64;
    if (b.content !== undefined) errors.push("content is only for csv and txt");
  } else if (b.contentBase64 !== undefined) errors.push("contentBase64 is only for xlsx");
  if (b.format === "xlsx") {
    // checked above
  } else if (typeof b.content !== "string" || b.content.trim() === "") errors.push("content is required");
  else if (b.content.length > 1_000_000) errors.push("content is too large");
  else if (b.content.includes("\u0000")) errors.push("content must be text");
  const product = text(b, "product", errors, { max: 200 });
  if (b.acceptSkipped !== undefined && typeof b.acceptSkipped !== "boolean") errors.push("acceptSkipped must be true or false");
  const purchaseReference = text(b, "purchaseReference", errors, { max: 100 });
  const sourceName = text(b, "sourceName", errors, { max: 200 });
  let acquisitionCostCents: number | undefined;
  let currency: string | undefined;
  if (b.acquisitionCostCents !== undefined) {
    if (!isCents(b.acquisitionCostCents) || b.acquisitionCostCents > 100_000_000) errors.push("acquisitionCostCents must be a whole number of cents, zero or more");
    else acquisitionCostCents = b.acquisitionCostCents;
  }
  if (b.currency !== undefined) {
    if (typeof b.currency !== "string" || !isCurrency(b.currency)) errors.push("currency must be a three-letter code such as EUR");
    else currency = b.currency;
  }
  if ((acquisitionCostCents === undefined) !== (currency === undefined) && !errors.length) errors.push("acquisitionCostCents and currency must be given together");
  if (errors.length) return fail(...errors);
  return ok({
    mode: b.mode as "preview" | "commit", format: b.format as "csv" | "txt" | "xlsx", content: b.format === "xlsx" ? "" : (b.content as string), ...(contentBase64 ? { contentBase64 } : {}), product, acceptSkipped: b.acceptSkipped === true,
    ...(purchaseReference ? { purchaseReference } : {}), ...(sourceName ? { sourceName } : {}),
    ...(acquisitionCostCents !== undefined && currency !== undefined ? { acquisitionCostCents, currency } : {}),
  });
}

/** Disabling a key: the same confirmation and reason as any other destructive action. */
export const parseLicenceDisable = parseConfirmedReason;

/**
 * Recording, correcting or clearing the supplier-confirmed expiry of ONE key (rule D-10). `expiresAt` is a full ISO 8601 UTC timestamp, or null to
 * remove the recorded expiry; a date needs the supplier's confirmation reference (`ref`), a removal must not have one. Always confirmed, always with a reason.
 */
export function parseLicenceExpiry(body: unknown): Result<{ expiresAt: Date | null; ref: string | null; reason: string }> {
  const r = asRecord(body);
  if (!r.ok) return r;
  const errors = unknownKeys(r.value, ["confirm", "expiresAt", "ref", "reason"]);
  if (r.value.confirm !== true) errors.push("confirm must be true");
  const reason = text(r.value, "reason", errors, { min: 3, max: 200, required: true });
  let expiresAt: Date | null = null;
  let ref: string | null = null;
  if (r.value.expiresAt === undefined) errors.push("expiresAt is required (a UTC timestamp, or null to remove the recorded expiry)");
  else if (r.value.expiresAt === null) {
    if (r.value.ref !== undefined && r.value.ref !== null) errors.push("ref must be left out when the expiry is removed");
  } else if (typeof r.value.expiresAt !== "string") errors.push("expiresAt must be a UTC timestamp such as 2027-03-01T00:00:00Z, or null");
  else {
    const parsed = parseExpiry(r.value.expiresAt);
    if ("error" in parsed) errors.push(parsed.error);
    else expiresAt = parsed.at;
    ref = text(r.value, "ref", errors, { min: 3, max: 200, required: true }) ?? null;
  }
  return errors.length ? fail(...errors) : ok({ expiresAt, ref, reason: reason! });
}

// ---------- bulk product import ----------

export interface ProductImportBody {
  mode: "inspect" | "preview" | "commit";
  format: "csv" | "xlsx";
  /** CSV text. */
  content?: string;
  /** XLSX bytes, base64. */
  contentBase64?: string;
  sourceName?: string;
  /** Target field -> source column header. Required for preview and commit. */
  mapping?: Record<string, string>;
  acceptSkipped: boolean;
}

export function parseProductImport(body: unknown): Result<ProductImportBody> {
  const r = asRecord(body);
  if (!r.ok) return r;
  const b = r.value;
  const errors = unknownKeys(b, ["mode", "format", "content", "contentBase64", "sourceName", "mapping", "acceptSkipped"]);
  if (!oneOfValue(b.mode, ["inspect", "preview", "commit"] as const)) errors.push("mode must be inspect, preview or commit");
  if (!oneOfValue(b.format, ["csv", "xlsx"] as const)) errors.push("format must be csv or xlsx");
  let content: string | undefined;
  let contentBase64: string | undefined;
  if (b.format === "csv") {
    if (typeof b.content !== "string" || b.content.trim() === "") errors.push("content is required");
    else if (b.content.length > 2_000_000) errors.push("content is too large");
    else content = b.content;
    if (b.contentBase64 !== undefined) errors.push("contentBase64 is only for xlsx");
  } else if (b.format === "xlsx") {
    if (typeof b.contentBase64 !== "string" || b.contentBase64 === "") errors.push("contentBase64 is required");
    else if (b.contentBase64.length > 2_900_000) errors.push("the file is too large");
    else if (b.contentBase64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b.contentBase64)) errors.push("contentBase64 must be base64");
    else contentBase64 = b.contentBase64;
    if (b.content !== undefined) errors.push("content is only for csv");
  }
  const sourceName = text(b, "sourceName", errors, { max: 200 });
  let mapping: Record<string, string> | undefined;
  if (b.mapping !== undefined) {
    if (!isRecord(b.mapping) || Object.keys(b.mapping).length > 40) errors.push("mapping must be an object of at most 40 entries");
    else if (Object.values(b.mapping).some((v) => typeof v !== "string" || v.length > 300)) errors.push("every mapping value must be a column name");
    else mapping = b.mapping as Record<string, string>;
  }
  if ((b.mode === "preview" || b.mode === "commit") && mapping === undefined) errors.push("mapping is required");
  if (b.acceptSkipped !== undefined && typeof b.acceptSkipped !== "boolean") errors.push("acceptSkipped must be true or false");
  if (errors.length) return fail(...errors);
  return ok({ mode: b.mode as ProductImportBody["mode"], format: b.format as ProductImportBody["format"], content, contentBase64, sourceName, mapping, acceptSkipped: b.acceptSkipped === true });
}

// ---------- product creation ----------

export function parseProductCreate(body: unknown): Result<import("../repositories/adminCatalogue").ProductCreate> {
  const r = asRecord(body);
  if (!r.ok) return r;
  const b = r.value;
  const errors = unknownKeys(b, ["name", "slug", "publisherId", "categoryId", "subcategoryId", "variantLabel", "shortDescription", "description", "platforms", "licenceType", "termMonths", "region"]);
  const name = text(b, "name", errors, { max: 160, required: true });
  const slugValue = slug(b, errors);
  const publisherId = id(b, "publisherId", errors, true);
  const categoryId = id(b, "categoryId", errors, true);
  const subcategoryId = b.subcategoryId === undefined || b.subcategoryId === null || b.subcategoryId === "" ? null : id(b, "subcategoryId", errors, false) ?? null;
  let licenceType: "subscription" | "perpetual" | "second_hand" | null = null;
  if (b.licenceType !== undefined && b.licenceType !== null && b.licenceType !== "") {
    if (oneOfValue(b.licenceType, LICENCE_TYPES)) licenceType = b.licenceType;
    else errors.push("licenceType is not a known licence type");
  }
  let region: string | null = null;
  if (b.region !== undefined && b.region !== null && b.region !== "") {
    if (oneOfValue(b.region, REGIONS)) region = b.region;
    else errors.push("region is not a known region");
  }
  let termMonths: number | null = null;
  if (b.termMonths !== undefined && b.termMonths !== null && b.termMonths !== "") {
    if (typeof b.termMonths !== "number" || !Number.isInteger(b.termMonths) || b.termMonths < 1 || b.termMonths > 600) errors.push("termMonths must be a whole number of months from 1 to 600");
    else termMonths = b.termMonths;
  }
  let platforms: string[] = [];
  if (b.platforms !== undefined) {
    if (!Array.isArray(b.platforms) || b.platforms.length > 10 || b.platforms.some((p) => typeof p !== "string" || p.trim() === "" || p.length > 40 || NO_CONTROL.test(p))) errors.push("platforms must be up to 10 short names");
    else platforms = (b.platforms as string[]).map((p) => p.trim());
  }
  const variantLabel = nullableText(b, "variantLabel", errors, 120) ?? null;
  const shortDescription = nullableText(b, "shortDescription", errors, 300) ?? null;
  const description = nullableText(b, "description", errors, 5000) ?? null;
  if (errors.length) return fail(...errors);
  return ok({ name: name!, slug: slugValue!, publisherId: publisherId!, categoryId: categoryId!, subcategoryId, platforms, licenceType, termMonths, region, variantLabel, shortDescription, description });
}

// ---------- promotion and own stock ----------

export function parseConfirm(body: unknown): Result<{ confirm: string }> {
  const r = asRecord(body);
  if (!r.ok) return r;
  const errors = unknownKeys(r.value, ["confirm"]);
  const confirm = text(r.value, "confirm", errors, { max: 120, required: true });
  return errors.length ? fail(...errors) : ok({ confirm: confirm! });
}

export function parseOwnStock(body: unknown): Result<{ supplierSku: string | null }> {
  const r = asRecord(body);
  if (!r.ok) return r;
  const b = r.value;
  const errors = unknownKeys(b, ["attestation", "supplierSku"]);
  if (b.attestation !== true) errors.push("attestation must be true: it confirms that Tresbizz is authorised to resell this product");
  let supplierSku: string | null = null;
  if (b.supplierSku !== undefined && b.supplierSku !== null && b.supplierSku !== "") {
    const s = text(b, "supplierSku", errors, { max: 64, required: true });
    if (s !== undefined && !SKU_RE.test(s)) errors.push("supplierSku may only contain letters, digits and . _ - /");
    else supplierSku = s ?? null;
  }
  return errors.length ? fail(...errors) : ok({ supplierSku });
}

export function parseInvite(body: unknown): Result<{ email: string; name: string; role: "admin" | "super_admin" }> {
  const r = asRecord(body);
  if (!r.ok) return r;
  const errors = unknownKeys(r.value, ["email", "name", "role"]);
  const email = normalizeEmail(r.value.email);
  const name = validateName(r.value.name);
  if (!email.ok) errors.push(...email.errors);
  if (!name.ok) errors.push(...name.errors);
  // The role is never defaulted: whoever invites must say what they are granting.
  if (r.value.role !== "admin" && r.value.role !== "super_admin") errors.push("role must be admin or super_admin");
  return errors.length || !email.ok || !name.ok ? fail(...errors) : ok({ email: email.value, name: name.value, role: r.value.role as "admin" | "super_admin" });
}

/** A destructive action needs an explicit confirmation flag and a short reason for the history. */
export function parseConfirmedReason(body: unknown): Result<{ reason: string }> {
  const r = asRecord(body);
  if (!r.ok) return r;
  const errors = unknownKeys(r.value, ["confirm", "reason"]);
  if (r.value.confirm !== true) errors.push("confirm must be true");
  const reason = text(r.value, "reason", errors, { min: 3, max: 200, required: true });
  return errors.length ? fail(...errors) : ok({ reason: reason! });
}

/**
 * An administrator's decision on a customer's report that a licence key does not work. `note` is shown to the customer on the ticket and
 * kept in the audit log, so it must not contain a key. It always needs a confirmation.
 */
export interface LicenceReportDecisionBody {
  decision: "replace" | "invalidate" | "decline";
  note: string;
  /** Manual fulfilment: a replacement is NEVER picked by the system. "replace" must name the inventory entry the staff member chose; any other decision must not. */
  replacementInventoryId: string | null;
}
export function parseLicenceReportDecision(body: unknown): Result<LicenceReportDecisionBody> {
  const r = asRecord(body);
  if (!r.ok) return r;
  const errors = unknownKeys(r.value, ["confirm", "decision", "note", "replacementInventoryId"]);
  if (r.value.confirm !== true) errors.push("confirm must be true");
  if (r.value.decision !== "replace" && r.value.decision !== "invalidate" && r.value.decision !== "decline") errors.push("decision must be replace, invalidate or decline");
  const note = text(r.value, "note", errors, { min: 5, max: 1000, required: true });
  const given = r.value.replacementInventoryId;
  let replacementInventoryId: string | null = null;
  if (r.value.decision === "replace") {
    if (!isId(given)) errors.push("replacementInventoryId: choose the replacement key (a replacement is never picked automatically)");
    else replacementInventoryId = given;
  } else if (given !== undefined && given !== null) errors.push("replacementInventoryId is only valid with decision replace");
  return errors.length ? fail(...errors) : ok({ decision: r.value.decision as LicenceReportDecisionBody["decision"], note: note!, replacementInventoryId });
}

// ---------- refunds ----------

export interface RefundBody {
  amountCents: number;
  reason: string;
  orderItemId: string | null;
  revealedAcknowledged: boolean;
}

/** A refund request: a whole number of cents (never a decimal amount), an explicit confirmation and a reason. Nothing else is accepted. */
export function parseRefundRequest(body: unknown): Result<RefundBody> {
  if (!isRecord(body)) return fail("body must be a JSON object");
  const errors = unknownKeys(body, ["amountCents", "reason", "confirm", "orderItemId", "revealedAcknowledged"]);
  if (body.confirm !== true) errors.push("confirm must be true");
  if (typeof body.amountCents !== "number" || !Number.isSafeInteger(body.amountCents) || body.amountCents <= 0) errors.push("amountCents must be a positive whole number of cents");
  const reason = text(body, "reason", errors, { min: 3, max: 200, required: true });
  const orderItemId = body.orderItemId === undefined || body.orderItemId === null ? null : id(body, "orderItemId", errors, true) ?? null;
  if (body.revealedAcknowledged !== undefined && typeof body.revealedAcknowledged !== "boolean") errors.push("revealedAcknowledged must be true or false");
  return errors.length ? fail(...errors) : ok({ amountCents: body.amountCents as number, reason: reason!, orderItemId, revealedAcknowledged: body.revealedAcknowledged === true });
}

/**
 * The team's manual-fulfilment form for ONE order. `action`: "note" saves the internal note and the activation flag, "processing" marks work as started,
 * "fulfil" records that the licence was delivered by hand. Fulfilling needs confirm: true AND an explicit activationRequired (true or false), so the
 * team can never tick "fulfilled" without saying whether activation was needed. The note is internal and must never hold a licence key.
 */
export interface ManualFulfilmentBody {
  action: "note" | "processing" | "fulfil";
  note: string | null;
  activationRequired: boolean | null;
}

export function parseManualFulfilment(body: unknown): Result<ManualFulfilmentBody> {
  const r = asRecord(body);
  if (!r.ok) return r;
  const errors = unknownKeys(r.value, ["action", "note", "activationRequired", "confirm"]);
  const action = r.value.action;
  if (action !== "note" && action !== "processing" && action !== "fulfil") errors.push("action must be note, processing or fulfil");
  const note = nullableText(r.value, "note", errors, 2000) ?? null;
  const ar = r.value.activationRequired;
  if (ar !== undefined && ar !== null && typeof ar !== "boolean") errors.push("activationRequired must be true or false");
  if (action === "fulfil") {
    if (r.value.confirm !== true) errors.push("confirm must be true: tick that the licence was delivered to the customer");
    if (typeof ar !== "boolean") errors.push("activationRequired must be true or false (was activation required for this product?)");
  }
  return errors.length ? fail(...errors) : ok({ action: action as ManualFulfilmentBody["action"], note, activationRequired: typeof ar === "boolean" ? ar : null });
}

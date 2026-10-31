// Bulk product import, the pure half: turn an uploaded CSV or XLSX into a table, apply the administrator's column mapping,
// validate every row against the same rules as the single-product form, and find duplicates inside the file. Nothing here
// touches the database; references (publisher, category) and clashes with existing products are checked in
// repositories/adminProductImport.ts. A row is never auto-corrected in a way that changes its meaning: a slug that is not a
// valid slug is an error, not something to be "tidied".

import { PRODUCT_FIELDS, normaliseHeader, suggestMapping, type ProductField, type Suggestion } from "../../lib/admin/productImportFields";
import { parseMoneyInput } from "../../lib/admin/format";
import { LICENCE_TYPES, REGIONS } from "../../types/catalogue";
import { isCurrency } from "../commerce/money";
import { looksLikeLegacyXls, looksLikeXlsx, readXlsx, SpreadsheetError } from "./xlsx";
import { readCsv } from "./licenceImport";
import { parsePriceInput, type PriceInput } from "./rules";

export const MAX_PRODUCT_ROWS = 1000;
export const MAX_CSV_CHARS = 2_000_000;
export const MAX_XLSX_BASE64_CHARS = 2_900_000;
export { SpreadsheetError };

export type ImportFormat = "csv" | "xlsx";
export type Mapping = Partial<Record<ProductField, string>>;

export interface Table {
  /** The header row as the file wrote it. */
  headers: string[];
  headerLine: number;
  rows: { line: number; cells: string[] }[];
  sheetName?: string;
}

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SKU_RE = /^[A-Za-z0-9][A-Za-z0-9._\-/]{0,63}$/;
// Control characters other than tab, line feed and carriage return are never text.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** Reads a file into a table. Throws SpreadsheetError (a message for the administrator) for anything unreadable. */
export function readTable(format: ImportFormat, input: { text?: string; bytes?: Buffer }): Table {
  let lines: { line: number; cells: string[] }[];
  let sheetName: string | undefined;
  if (format === "csv") {
    let text = input.text ?? "";
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    if (text.trim() === "") throw new SpreadsheetError("The file is empty.");
    if (text.length > MAX_CSV_CHARS) throw new SpreadsheetError(`The file is larger than ${MAX_CSV_CHARS / 1_000_000} MB of text.`);
    if (text.includes("\u0000") || text.startsWith("PK")) throw new SpreadsheetError("This does not look like a CSV text file. For an Excel workbook choose the XLSX format.");
    lines = readCsv(text);
  } else {
    const bytes = input.bytes ?? Buffer.alloc(0);
    if (looksLikeLegacyXls(bytes)) throw new SpreadsheetError("This is an old binary .xls workbook. Save it as .xlsx (or export it as CSV) and upload that.");
    if (!looksLikeXlsx(bytes) && bytes.length > 0) throw new SpreadsheetError("This is not an .xlsx workbook.");
    const sheet = readXlsx(bytes);
    sheetName = sheet.name;
    lines = sheet.rows.filter((r) => r.cells.some((c) => c.trim() !== ""));
  }
  if (lines.length === 0) throw new SpreadsheetError("The file has no rows.");
  const [head, ...rows] = lines;
  const headers = head.cells.map((h) => h.normalize("NFC").trim());
  if (headers.every((h) => h === "")) throw new SpreadsheetError("The first row must be a header row naming each column.");
  if (rows.length === 0) throw new SpreadsheetError("The file has a header row but no products.");
  if (rows.length > MAX_PRODUCT_ROWS) throw new SpreadsheetError(`The file has ${rows.length.toLocaleString("en")} products; the limit is ${MAX_PRODUCT_ROWS.toLocaleString("en")} per import. Split it into smaller files.`);
  return { headers, headerLine: head.line, rows, sheetName };
}

export interface Inspection extends Suggestion {
  headers: string[];
  rowCount: number;
  sheetName?: string;
}

export function inspect(table: Table): Inspection {
  return { headers: table.headers.filter((h) => h !== ""), rowCount: table.rows.length, sheetName: table.sheetName, ...suggestMapping(table.headers) };
}

/** Checks a mapping sent by the client against the file's real headers. Returns the problems; empty means it is usable. */
export function checkMapping(table: Table, mapping: unknown): { mapping: Mapping; problems: string[] } {
  const problems: string[] = [];
  const out: Mapping = {};
  const known = new Set(PRODUCT_FIELDS.map((f) => f.field));
  const byHeader = new Map<string, number>();
  for (const h of table.headers) if (h !== "") byHeader.set(h, (byHeader.get(h) ?? 0) + 1);
  const norm = new Map<string, string[]>();
  for (const h of table.headers) if (h !== "") norm.set(normaliseHeader(h), [...(norm.get(normaliseHeader(h)) ?? []), h]);
  for (const [k, hs] of norm) if (hs.length > 1) problems.push(`The columns ${hs.map((h) => `"${h}"`).join(" and ")} have the same name (${k}). Rename one of them.`);
  if (typeof mapping !== "object" || mapping === null || Array.isArray(mapping)) return { mapping: out, problems: [...problems, "The column mapping is missing."] };
  const used = new Map<string, ProductField>();
  for (const [field, header] of Object.entries(mapping as Record<string, unknown>)) {
    if (!known.has(field as ProductField)) { problems.push(`"${field}" is not a product field.`); continue; }
    if (header === null || header === undefined || header === "") continue;
    if (typeof header !== "string" || !byHeader.has(header)) { problems.push(`The file has no column "${String(header)}".`); continue; }
    const other = used.get(header);
    if (other) { problems.push(`The column "${header}" is mapped to both "${other}" and "${field}".`); continue; }
    used.set(header, field as ProductField);
    out[field as ProductField] = header;
  }
  for (const f of PRODUCT_FIELDS) if (f.required && !out[f.field]) problems.push(`The required field "${f.label}" is not mapped to a column.`);
  return { mapping: out, problems };
}

export interface ProductRow {
  line: number;
  name: string;
  slug: string;
  publisher: string;
  category: string;
  subcategory: string | null;
  variantLabel: string | null;
  sku: string | null;
  shortDescription: string | null;
  description: string | null;
  platforms: string[];
  licenceType: "subscription" | "perpetual" | "second_hand" | null;
  termMonths: number | null;
  region: string | null;
  price: PriceInput | null;
  image: { url: string; alt: string | null } | null;
}

export interface RowResult {
  line: number;
  /** Present when the row has no errors of its own. */
  row?: ProductRow;
  /** What the row would have been called, for the error table. */
  label: string;
  errors: string[];
}

const single = (v: string) => v.normalize("NFC").replace(/\s+/g, " ").trim();
const multi = (v: string) => v.normalize("NFC").replace(/\r\n?/g, "\n").trim();

/** Applies the mapping and validates each row on its own. Duplicates and references are judged afterwards. */
export function parseRows(table: Table, mapping: Mapping): RowResult[] {
  const col = new Map<ProductField, number>();
  for (const [field, header] of Object.entries(mapping)) {
    const i = table.headers.indexOf(header as string);
    if (i >= 0) col.set(field as ProductField, i);
  }
  return table.rows.map((r) => {
    const errors: string[] = [];
    const raw = (f: ProductField): string => {
      const i = col.get(f);
      return i === undefined ? "" : (r.cells[i] ?? "");
    };
    const text = (f: ProductField, max: number, o: { required?: boolean; min?: number; lines?: boolean } = {}): string | null => {
      const v = raw(f);
      if (CONTROL.test(v)) { errors.push(`${label(f)} contains a control character.`); return null; }
      const s = o.lines ? multi(v) : single(v);
      if (s === "") { if (o.required) errors.push(`${label(f)} is required.`); return null; }
      if (s.length < (o.min ?? 1) || s.length > max) { errors.push(`${label(f)} must be ${o.min && o.min > 1 ? `${o.min} to ` : "up to "}${max} characters (it has ${s.length}).`); return null; }
      return s;
    };
    const name = text("name", 160, { required: true });
    let slug = text("slug", 80, { required: true, min: 2 });
    if (slug !== null && !SLUG_RE.test(slug)) { errors.push("Slug may only contain lower-case letters, digits and single hyphens."); slug = null; }
    const publisher = text("publisher", 160, { required: true });
    const category = text("category", 160, { required: true });
    const subcategory = text("subcategory", 160);
    const variantLabel = text("variantLabel", 120);
    let sku = text("sku", 64);
    if (sku !== null && !SKU_RE.test(sku)) { errors.push("SKU may contain letters, digits and . _ - / (up to 64 characters)."); sku = null; }
    const shortDescription = text("shortDescription", 300);
    const description = text("description", 5000, { lines: true });

    let platforms: string[] = [];
    const pv = raw("platforms");
    if (pv.trim() !== "") {
      const parts = [...new Set(pv.split(/[;|,]/).map(single).filter(Boolean))];
      if (parts.length > 10 || parts.some((p) => p.length > 40 || CONTROL.test(p))) errors.push("Platforms must be up to 10 short names separated by ; or |.");
      else platforms = parts;
    }

    let licenceType: ProductRow["licenceType"] = null;
    const lv = single(raw("licenceType")).toLowerCase().replace(/[\s-]+/g, "_");
    if (lv !== "") {
      if ((LICENCE_TYPES as readonly string[]).includes(lv.replace("_", "-")) || lv === "second_hand") licenceType = lv.replace("-", "_") as ProductRow["licenceType"];
      else errors.push(`Licence type "${single(raw("licenceType"))}" is not one of perpetual, subscription or second_hand.`);
    }

    let termMonths: number | null = null;
    const tv = single(raw("termMonths"));
    if (tv !== "") {
      if (!/^\d{1,3}$/.test(tv) || Number(tv) < 1 || Number(tv) > 600) errors.push(`Term (months) must be a whole number from 1 to 600 (it is "${tv}").`);
      else termMonths = Number(tv);
    }

    let region: string | null = null;
    const rv = single(raw("region")).toUpperCase();
    if (rv !== "") {
      if ((REGIONS as readonly string[]).includes(rv)) region = rv;
      else errors.push(`Region "${single(raw("region"))}" is not one of ${REGIONS.join(", ")}.`);
    }

    // Prices: parsed from decimal text, then judged by exactly the rule the price form uses.
    let price: PriceInput | null = null;
    const sv = single(raw("sellingPrice"));
    const lpv = single(raw("listPrice"));
    if (sv !== "" || lpv !== "") {
      const selling = sv === "" ? null : parseMoneyInput(sv);
      const list = lpv === "" ? null : parseMoneyInput(lpv);
      const cur = single(raw("currency")).toUpperCase();
      let ok = true;
      if (sv !== "" && selling === null) { errors.push(`Selling price "${sv}" is not an amount such as 49.90 (no thousands separators, at most two decimals).`); ok = false; }
      if (lpv !== "" && list === null) { errors.push(`List price "${lpv}" is not an amount such as 79.90 (no thousands separators, at most two decimals).`); ok = false; }
      if (!isCurrency(cur)) { errors.push("A price needs a three-letter currency such as EUR."); ok = false; }
      const tax = single(raw("taxInclusive")).toLowerCase();
      let taxInclusive = false;
      if (tax !== "") {
        if (["true", "yes", "1"].includes(tax)) taxInclusive = true;
        else if (["false", "no", "0"].includes(tax)) taxInclusive = false;
        else { errors.push(`"Prices include tax" must be true or false (it is "${tax}").`); ok = false; }
      }
      if (ok) {
        const checked = parsePriceInput({ currency: cur, referencePriceCents: null, sellingPriceCents: selling, listPriceCents: list, taxInclusive });
        if (checked.ok) price = checked.value;
        else errors.push(...checked.errors);
      }
    }

    let image: ProductRow["image"] = null;
    const iu = single(raw("imageUrl"));
    if (iu !== "") {
      let u: URL | null = null;
      try { u = new URL(iu); } catch { /* reported below */ }
      if (!u || u.protocol !== "https:" || u.username || u.password || iu.length > 500) errors.push("Image URL must be an https address of at most 500 characters, without a user name or password.");
      else image = { url: u.toString(), alt: text("imageAlt", 200) };
    }

    const lbl = (name ?? single(raw("name"))) || "(no name)";
    const base = { line: r.line, label: slug ? `${lbl} (${slug})` : lbl, errors };
    if (errors.length || !name || !slug || !publisher || !category) return { ...base, errors: errors.length ? errors : ["The row is incomplete."] };
    return { ...base, row: { line: r.line, name, slug, publisher, category, subcategory, variantLabel, sku, shortDescription, description, platforms, licenceType, termMonths, region, price, image } };
  });
}

const label = (f: ProductField) => PRODUCT_FIELDS.find((x) => x.field === f)?.label ?? f;

/** Marks later rows that repeat an earlier row's slug or SKU. The first occurrence wins; nothing is merged. */
export function findDuplicatesInFile(results: RowResult[]): Map<number, string> {
  const dups = new Map<number, string>();
  const slugs = new Map<string, number>();
  const skus = new Map<string, number>();
  for (const r of results) {
    if (!r.row) continue;
    const s = r.row.slug.toLowerCase();
    const k = r.row.sku?.toLowerCase();
    const sFirst = slugs.get(s);
    const kFirst = k ? skus.get(k) : undefined;
    if (sFirst !== undefined) dups.set(r.line, `The slug "${r.row.slug}" already appears on line ${sFirst}.`);
    else if (kFirst !== undefined) dups.set(r.line, `The SKU "${r.row.sku}" already appears on line ${kFirst}.`);
    else {
      slugs.set(s, r.line);
      if (k) skus.set(k, r.line);
    }
  }
  return dups;
}

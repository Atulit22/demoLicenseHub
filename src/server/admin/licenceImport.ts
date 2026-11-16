// Licence key import: parsing and row classification. Pure functions, no I/O, so the rules are unit-testable.
//
// A file is CSV or the first visible sheet of an XLSX workbook (`product,license_key,region`, header required, `region`
// optional), or TXT (one key per line, the product is chosen separately). Parsing only checks shape; whether the product exists, the key is a duplicate or
// already stocked is decided by the repository against the database. Plaintext keys live only in the parsed rows,
// are never put in a message or a log line, and are masked in everything returned to the browser.

import { looksLikeLegacyXls, looksLikeXlsx, readXlsx, SpreadsheetError } from "./xlsx";

export const MAX_IMPORT_ROWS = 5000;
export const MAX_IMPORT_CHARS = 1_000_000;

/** Printable ASCII, no spaces: the shape of every key format LicenseHub's suppliers use (dashes, dots, plus, equals, ...). */
const KEY_RE = /^[\x21-\x7e]{6,200}$/;
const REGIONS = ["EU", "DACH", "UK", "US", "APAC", "WW"];

export interface ParsedRow {
  /** 1-based line in the file, header included, so a message points at what the admin sees in their editor. */
  line: number;
  product: string;
  key: string;
  region: string | null;
  /** Supplier-confirmed end of the licence (UTC instant), when the file gives one. */
  expiresAt: Date | null;
  /** The supplier's confirmation reference for that date, when the row gives its own (otherwise the batch's purchase reference is used). */
  expiryRef: string | null;
}

export interface RowIssue {
  line: number;
  reason: string;
}

export interface ParseResult {
  rows: ParsedRow[];
  issues: RowIssue[];
  /** Set when the file as a whole cannot be read (no header, too many rows): nothing can be imported. */
  fatal: string | null;
}

/** Minimal RFC 4180 reader: quoted fields, doubled quotes, CRLF or LF. Returns rows of cells with their starting line. */
export function readCsv(text: string): { line: number; cells: string[] }[] {
  const out: { line: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  let line = 1;
  let start = 1;
  const endRow = () => {
    cells.push(cell);
    if (cells.some((c) => c.trim() !== "")) out.push({ line: start, cells });
    cells = [];
    cell = "";
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else { if (ch === "\n") line++; cell += ch; }
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === ",") { cells.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      endRow();
      line++;
      start = line;
    } else cell += ch;
  }
  if (cell !== "" || cells.length) endRow();
  return out;
}

const HEADER_ALIASES: Record<string, string> = {
  product: "product", sku: "product", variant: "product",
  license_key: "key", licence_key: "key", key: "key", licensekey: "key", licencekey: "key",
  region: "region",
  expires: "expires", expires_at: "expires", expiry: "expires", expiry_date: "expires", expiration: "expires", expiration_date: "expires",
  expiry_ref: "expiryRef", expiry_reference: "expiryRef", expiry_confirmation: "expiryRef",
};

/**
 * A supplier-confirmed expiry: a full ISO 8601 timestamp WITH a zone ("2027-03-01T00:00:00Z" or "2027-03-01T02:00:00+02:00"), read as the exact UTC
 * instant it names. A bare date is refused on purpose: it does not say at what moment the licence ends, and guessing either way would
 * show a customer an expiry that is wrong (too early, or too late). Returns the instant or the reason it is not acceptable.
 */
export function parseExpiry(raw: string): { at: Date } | { error: string } {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.exec(raw.trim());
  if (!m) return { error: "the expiry must be a full UTC timestamp such as 2027-03-01T00:00:00Z (a bare date is ambiguous and is not accepted)" };
  const [y, mo, d, h, mi] = [m[1], m[2], m[3], m[4], m[5]].map(Number);
  const calendar = new Date(Date.UTC(y, mo - 1, d));
  if (calendar.getUTCFullYear() !== y || calendar.getUTCMonth() !== mo - 1 || calendar.getUTCDate() !== d || h > 23 || mi > 59 || Number(m[6] ?? 0) > 59) return { error: "the expiry is not a real date and time" };
  const zone = m[7];
  if (zone !== "Z" && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4, 6)) > 59)) return { error: "the expiry has an impossible time zone offset" };
  const at = new Date(raw.trim());
  if (Number.isNaN(at.getTime())) return { error: "the expiry is not a real date and time" };
  if (at.getUTCFullYear() > 2100) return { error: "the expiry is too far in the future to be a real licence term" };
  return { at };
}

export function checkKeyShape(key: string): string | null {
  if (key === "") return "the key is empty";
  if (!KEY_RE.test(key)) return "the key must be 6 to 200 printable characters with no spaces";
  return null;
}

type Table = { line: number; cells: string[] }[];

/** A header row plus data rows, from a CSV or a worksheet. `spreadsheet` turns on the checks that only a workbook needs. */
function fromTable(table: Table, product: string | undefined, spreadsheet: boolean): ParseResult {
  const rows: ParsedRow[] = [];
  const issues: RowIssue[] = [];
  if (table.length === 0) return { rows, issues, fatal: "the file is empty" };
  const header = table[0].cells.map((c) => HEADER_ALIASES[c.trim().toLowerCase().replace(/[\s-]+/g, "_")] ?? null);
  const col = { product: header.indexOf("product"), key: header.indexOf("key"), region: header.indexOf("region"), expires: header.indexOf("expires"), expiryRef: header.indexOf("expiryRef") };
  if (col.key < 0 || (col.product < 0 && !product)) return { rows, issues, fatal: "the first line must name the columns: product, license_key and (optionally) region, expires and expiry_ref" };
  // Two columns that both mean "key" (or product, or region) would make the file ambiguous: refuse rather than guess which one is meant.
  for (const name of ["product", "key", "region", "expires", "expiryRef"]) {
    if (header.filter((h) => h === name).length > 1) return { rows, issues, fatal: `the first line names the ${name === "key" ? "license_key" : name === "expiryRef" ? "expiry_ref" : name} column more than once` };
  }
  if (col.expiryRef >= 0 && col.expires < 0) return { rows, issues, fatal: "the file has an expiry_ref column but no expires column" };
  for (const { line, cells } of table.slice(1)) {
    const ref = (col.product >= 0 ? cells[col.product] ?? "" : product ?? "").trim();
    const key = (cells[col.key] ?? "").trim();
    const region = col.region >= 0 ? (cells[col.region] ?? "").trim().toUpperCase() : "";
    const expiresRaw = col.expires >= 0 ? (cells[col.expires] ?? "").trim() : "";
    const expiry = expiresRaw === "" ? null : parseExpiry(expiresRaw);
    const expiryRef = col.expiryRef >= 0 ? (cells[col.expiryRef] ?? "").trim() : "";
    // The workbook reader reports an Excel error cell (#DIV/0!, #REF!...) as "#ERROR:<code>": that is never a key.
    if (spreadsheet && key.startsWith("#ERROR:")) issues.push({ line, reason: "the key cell holds a spreadsheet error, not a key" });
    else if (ref === "") issues.push({ line, reason: "the product is missing" });
    else if (checkKeyShape(key)) issues.push({ line, reason: checkKeyShape(key)! });
    else if (region !== "" && !REGIONS.includes(region)) issues.push({ line, reason: `region must be one of ${REGIONS.join(", ")}` });
    else if (expiry && "error" in expiry) issues.push({ line, reason: expiry.error });
    else if (expiryRef !== "" && expiresRaw === "") issues.push({ line, reason: "an expiry reference is given without an expiry" });
    else if (expiryRef.length > 200) issues.push({ line, reason: "the expiry reference is longer than 200 characters" });
    else rows.push({ line, product: ref, key, region: region || null, expiresAt: expiry && "at" in expiry ? expiry.at : null, expiryRef: expiryRef || null });
  }
  return finish(rows, issues);
}

function finish(rows: ParsedRow[], issues: RowIssue[]): ParseResult {
  if (rows.length + issues.length > MAX_IMPORT_ROWS) return { rows: [], issues: [], fatal: `a file may hold at most ${MAX_IMPORT_ROWS} rows` };
  if (rows.length + issues.length === 0) return { rows, issues, fatal: "the file has no rows" };
  return { rows, issues, fatal: null };
}

export function parseImport(text: string, format: "csv" | "txt", product?: string): ParseResult {
  const body = text.replace(/^﻿/, "");
  if (body.length > MAX_IMPORT_CHARS) return { rows: [], issues: [], fatal: "the file is too large" };
  if (format === "csv") {
    // A workbook uploaded as "CSV" is a ZIP package: say so instead of reporting a confusing header problem.
    if (body.startsWith("PK")) return { rows: [], issues: [], fatal: "this looks like an Excel workbook, not a CSV text file: choose the XLSX format" };
    return fromTable(readCsv(body), product, false);
  }
  const rows: ParsedRow[] = [];
  const issues: RowIssue[] = [];
  if (!product) return { rows, issues, fatal: "choose the product these keys belong to" };
  body.split(/\r?\n/).forEach((raw, i) => {
    const key = raw.trim();
    if (key === "") return;
    const bad = checkKeyShape(key);
    if (bad) issues.push({ line: i + 1, reason: bad });
    else rows.push({ line: i + 1, product, key, region: null, expiresAt: null, expiryRef: null });
  });
  return finish(rows, issues);
}

/**
 * The first visible sheet of an .xlsx workbook, read by the project's dependency-free reader (size, zip-bomb, CRC and row
 * caps live there). Anything it refuses (corrupt, macro-enabled, legacy .xls, no sheet) becomes the reason the file is
 * unreadable, never a partial parse.
 */
export function parseXlsxImport(bytes: Buffer, product?: string): ParseResult {
  if (bytes.length === 0) return { rows: [], issues: [], fatal: "the file is empty" };
  if (looksLikeLegacyXls(bytes)) return { rows: [], issues: [], fatal: "this is an old binary .xls workbook: save it as .xlsx (or export it as CSV)" };
  if (!looksLikeXlsx(bytes)) return { rows: [], issues: [], fatal: "this is not an .xlsx workbook" };
  try {
    const sheet = readXlsx(bytes);
    return fromTable(sheet.rows.filter((r) => r.cells.some((c) => c.trim() !== "")), product, true);
  } catch (e) {
    if (e instanceof SpreadsheetError) return { rows: [], issues: [], fatal: e.message };
    throw e;
  }
}

/** Shows only the end of a key so a row can be recognised without revealing it. */
export const maskKey = (key: string): string => (key.length <= 8 ? "••••" : `••••${key.slice(-4)}`);

// Licence key import: parsing and row classification. Pure functions, no I/O, so the rules are unit-testable.
//
// A file is CSV (`product,license_key,region`, header required, `region` optional) or TXT (one key per line, the
// product is chosen separately). Parsing only checks shape; whether the product exists, the key is a duplicate or
// already stocked is decided by the repository against the database. Plaintext keys live only in the parsed rows,
// are never put in a message or a log line, and are masked in everything returned to the browser.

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
};

export function checkKeyShape(key: string): string | null {
  if (key === "") return "the key is empty";
  if (!KEY_RE.test(key)) return "the key must be 6 to 200 printable characters with no spaces";
  return null;
}

export function parseImport(text: string, format: "csv" | "txt", product?: string): ParseResult {
  const body = text.replace(/^﻿/, "");
  if (body.length > MAX_IMPORT_CHARS) return { rows: [], issues: [], fatal: "the file is too large" };
  const rows: ParsedRow[] = [];
  const issues: RowIssue[] = [];

  if (format === "txt") {
    if (!product) return { rows, issues, fatal: "choose the product these keys belong to" };
    body.split(/\r?\n/).forEach((raw, i) => {
      const key = raw.trim();
      if (key === "") return;
      const bad = checkKeyShape(key);
      if (bad) issues.push({ line: i + 1, reason: bad });
      else rows.push({ line: i + 1, product, key, region: null });
    });
  } else {
    const table = readCsv(body);
    if (table.length === 0) return { rows, issues, fatal: "the file is empty" };
    const header = table[0].cells.map((c) => HEADER_ALIASES[c.trim().toLowerCase().replace(/[\s-]+/g, "_")] ?? null);
    const col = { product: header.indexOf("product"), key: header.indexOf("key"), region: header.indexOf("region") };
    if (col.key < 0 || (col.product < 0 && !product)) return { rows, issues, fatal: "the first line must name the columns: product, license_key and (optionally) region" };
    for (const { line, cells } of table.slice(1)) {
      const ref = (col.product >= 0 ? cells[col.product] ?? "" : product ?? "").trim();
      const key = (cells[col.key] ?? "").trim();
      const region = col.region >= 0 ? (cells[col.region] ?? "").trim().toUpperCase() : "";
      if (ref === "") issues.push({ line, reason: "the product is missing" });
      else if (checkKeyShape(key)) issues.push({ line, reason: checkKeyShape(key)! });
      else if (region !== "" && !REGIONS.includes(region)) issues.push({ line, reason: `region must be one of ${REGIONS.join(", ")}` });
      else rows.push({ line, product: ref, key, region: region || null });
    }
  }
  if (rows.length + issues.length > MAX_IMPORT_ROWS) return { rows: [], issues: [], fatal: `a file may hold at most ${MAX_IMPORT_ROWS} rows` };
  if (rows.length + issues.length === 0) return { rows, issues, fatal: "the file has no rows" };
  return { rows, issues, fatal: null };
}

/** Shows only the end of a key so a row can be recognised without revealing it. */
export const maskKey = (key: string): string => (key.length <= 8 ? "••••" : `••••${key.slice(-4)}`);

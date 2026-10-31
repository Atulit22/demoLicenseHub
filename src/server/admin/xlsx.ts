// A small, strict reader for ordinary .xlsx workbooks (Excel, LibreOffice, Google Sheets): the first visible worksheet as
// rows of text. It has no dependency: a ZIP central-directory reader on node:zlib plus a tolerant tokenizer for the three XML
// parts that matter (workbook, shared strings, sheet).
//
// It reads untrusted uploads, so it is limited on every axis an attacker can inflate:
//   - the file is capped; each part is inflated with a hard output ceiling (a zip bomb cannot allocate more than that),
//     and a part whose real size differs from the size its header declares is refused;
//   - the CRC of every part it reads is checked;
//   - XML is never handed to a parser that resolves entities or DTDs: it is scanned with fixed patterns, a DOCTYPE is
//     ignored, and only the five predefined entities and numeric character references are decoded;
//   - rows, columns and cell length are capped.
// It does NOT support zip64, encryption, macro workbooks (.xlsm), the legacy binary .xls format, or formulas (the cached
// result is read). Anything it cannot read is refused with a clear message instead of being guessed at.

import { crc32, inflateRawSync } from "node:zlib";

export const MAX_XLSX_BYTES = 2 * 1024 * 1024;
const MAX_PART_BYTES = 20 * 1024 * 1024;
const MAX_ROWS = 20_000;
const MAX_COLUMNS = 100;
const MAX_CELL_CHARS = 10_000;

export class SpreadsheetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpreadsheetError";
  }
}
const refuse = (message: string): never => {
  throw new SpreadsheetError(message);
};

// ---------- ZIP ----------

interface Entry {
  name: string;
  method: number;
  crc: number;
  csize: number;
  usize: number;
  offset: number;
}

function readZip(buf: Buffer): Map<string, Entry> {
  if (buf.length < 22 || buf.readUInt32LE(0) !== 0x04034b50) refuse("This is not an .xlsx workbook (it is not a ZIP package).");
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65_535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) refuse("The workbook is damaged (no ZIP directory).");
  const total = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) refuse("ZIP64 workbooks are not supported. Save the file again as a normal .xlsx, or export it as CSV.");
  if (cdOffset + cdSize > buf.length || total > 5000) refuse("The workbook is damaged (bad ZIP directory).");
  const entries = new Map<string, Entry>();
  let p = cdOffset;
  for (let n = 0; n < total; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) refuse("The workbook is damaged (bad ZIP directory entry).");
    const flags = buf.readUInt16LE(p + 8);
    if (flags & 1) refuse("Encrypted or password-protected workbooks are not supported.");
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    entries.set(name, { name, method: buf.readUInt16LE(p + 10), crc: buf.readUInt32LE(p + 16), csize: buf.readUInt32LE(p + 20), usize: buf.readUInt32LE(p + 24), offset: buf.readUInt32LE(p + 42) });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function readPart(buf: Buffer, e: Entry): string {
  if (e.csize === 0xffffffff || e.usize === 0xffffffff || e.offset === 0xffffffff) refuse("ZIP64 workbooks are not supported.");
  if (e.usize > MAX_PART_BYTES) refuse(`A part of the workbook is larger than ${MAX_PART_BYTES / 1024 / 1024} MB when unpacked.`);
  if (e.offset + 30 > buf.length || buf.readUInt32LE(e.offset) !== 0x04034b50) refuse("The workbook is damaged (bad entry header).");
  const start = e.offset + 30 + buf.readUInt16LE(e.offset + 26) + buf.readUInt16LE(e.offset + 28);
  if (start + e.csize > buf.length) refuse("The workbook is damaged (truncated).");
  const raw = buf.subarray(start, start + e.csize);
  let out: Buffer;
  if (e.method === 0) out = Buffer.from(raw);
  else if (e.method === 8) {
    try {
      out = inflateRawSync(raw, { maxOutputLength: MAX_PART_BYTES });
    } catch {
      return refuse("The workbook is damaged or unpacks to more than the allowed size.");
    }
  } else return refuse("The workbook uses an unsupported compression method.");
  if (out.length !== e.usize) refuse("The workbook is damaged (a part's size does not match its header).");
  if (typeof crc32 === "function" && crc32(out) !== e.crc) refuse("The workbook is damaged (checksum mismatch).");
  return out.toString("utf8");
}

// ---------- XML (fixed patterns; no entity or DTD processing) ----------

const NS = "(?:[A-Za-z0-9_]+:)?";

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|amp|lt|gt|quot|apos);/g, (_, ref: string) => {
    switch (ref) {
      case "amp": return "&";
      case "lt": return "<";
      case "gt": return ">";
      case "quot": return '"';
      case "apos": return "'";
    }
    const cp = ref[1] === "x" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
    // Tab, newline and carriage return are legal; other control characters and surrogates are not text.
    if (cp === 9 || cp === 10 || cp === 13 || (cp >= 32 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff))) return String.fromCodePoint(cp);
    return "";
  });
}

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out[m[1].replace(/^[A-Za-z0-9_]+:/, (p) => (p === "xml:" ? p : ""))] = decode(m[2] ?? m[3] ?? "");
  return out;
}

/** The text of a string item: every <t> run, without phonetic (<rPh>) runs. */
function textOf(xml: string): string {
  const clean = xml.replace(new RegExp(`<${NS}rPh\\b[\\s\\S]*?</${NS}rPh>`, "g"), "");
  let s = "";
  for (const m of clean.matchAll(new RegExp(`<${NS}t\\b[^>]*?(?:/>|>([\\s\\S]*?)</${NS}t>)`, "g"))) s += decode(m[1] ?? "");
  return s;
}

function sharedStrings(xml: string): string[] {
  const out: string[] = [];
  for (const m of xml.matchAll(new RegExp(`<${NS}si\\b[^>]*?(?:/>|>([\\s\\S]*?)</${NS}si>)`, "g"))) {
    out.push(textOf(m[1] ?? ""));
    if (out.length > 500_000) refuse("The workbook has too many distinct strings.");
  }
  return out;
}

/**
 * Excel stores a number as a full IEEE double, so 79.9 can appear in the XML as 79.900000000000006. Excel itself shows only
 * 15 significant digits, and so does a person typing a price: round to those, so a price reads as it was typed.
 */
function plainNumber(text: string): string {
  if (!/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(text)) return text;
  const n = Number(text);
  return Number.isFinite(n) ? String(Number(n.toPrecision(15))) : text;
}

function columnIndex(ref: string): number {
  const letters = /^([A-Z]{1,3})\d*$/.exec(ref)?.[1];
  if (!letters) return -1;
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

// ---------- workbook ----------

export interface Sheet {
  name: string;
  /** Rows of text, left to right from column A; a row is padded to the sheet's widest used column. Completely empty rows are kept (with their 1-based `line`). */
  rows: { line: number; cells: string[] }[];
}

export function looksLikeXlsx(buf: Buffer): boolean {
  return buf.length > 4 && buf.readUInt32LE(0) === 0x04034b50;
}
export const looksLikeLegacyXls = (buf: Buffer): boolean => buf.length > 8 && buf.readUInt32BE(0) === 0xd0cf11e0;

export function readXlsx(buf: Buffer): Sheet {
  if (buf.length === 0) refuse("The file is empty.");
  if (buf.length > MAX_XLSX_BYTES) refuse(`The file is larger than ${MAX_XLSX_BYTES / 1024 / 1024} MB.`);
  if (looksLikeLegacyXls(buf)) refuse("This is an old binary .xls workbook. Save it as .xlsx (or export it as CSV) and upload that.");
  const zip = readZip(buf);
  if ([...zip.keys()].some((n) => /vbaProject\.bin$/i.test(n))) refuse("Macro-enabled workbooks (.xlsm) are not accepted. Save a macro-free .xlsx.");
  const part = (name: string): string | null => {
    const e = zip.get(name);
    return e ? readPart(buf, e) : null;
  };

  const workbook = part("xl/workbook.xml");
  if (workbook === null) return refuse("This is a ZIP file but not an Excel workbook (no workbook part).");
  const rels = part("xl/_rels/workbook.xml.rels") ?? "";
  const relTarget = new Map<string, string>();
  for (const m of rels.matchAll(new RegExp(`<${NS}Relationship\\b([^>]*?)/?>`, "g"))) {
    const a = attrs(m[1]);
    if (a.Id && a.Target) relTarget.set(a.Id, a.Target);
  }
  let chosen: { name: string; target: string } | null = null;
  for (const m of workbook.matchAll(new RegExp(`<${NS}sheet\\b([^>]*?)/?>`, "g"))) {
    const a = attrs(m[1]);
    if (a.state === "hidden" || a.state === "veryHidden") continue;
    const rid = Object.entries(a).find(([k]) => k === "id")?.[1];
    const target = rid ? relTarget.get(rid) : undefined;
    if (target) { chosen = { name: a.name ?? "Sheet", target }; break; }
  }
  if (!chosen) return refuse("The workbook has no visible worksheet.");
  const sheetPath = chosen.target.startsWith("/") ? chosen.target.slice(1) : `xl/${chosen.target}`.replace(/xl\/\.\.\//, "");
  const sheetXml = part(sheetPath);
  if (sheetXml === null) return refuse("The first worksheet could not be found in the workbook.");
  const strings = sharedStrings(part("xl/sharedStrings.xml") ?? "");

  const rows: Sheet["rows"] = [];
  let lastLine = 0;
  for (const rm of sheetXml.matchAll(new RegExp(`<${NS}row\\b([^>]*?)(?:/>|>([\\s\\S]*?)</${NS}row>)`, "g"))) {
    const ra = attrs(rm[1]);
    const line = ra.r && /^\d+$/.test(ra.r) ? Number(ra.r) : lastLine + 1;
    lastLine = line;
    if (rows.length >= MAX_ROWS) refuse(`The sheet has more than ${MAX_ROWS.toLocaleString("en")} rows.`);
    const cells: string[] = [];
    for (const cm of (rm[2] ?? "").matchAll(new RegExp(`<${NS}c\\b([^>]*?)(?:/>|>([\\s\\S]*?)</${NS}c>)`, "g"))) {
      const ca = attrs(cm[1]);
      const col = ca.r ? columnIndex(ca.r) : cells.length;
      if (col < 0 || col >= MAX_COLUMNS) { if (col >= MAX_COLUMNS) continue; refuse("The sheet has a cell with an unreadable address."); }
      const inner = cm[2] ?? "";
      let value = "";
      const v = new RegExp(`<${NS}v\\b[^>]*?>([\\s\\S]*?)</${NS}v>`).exec(inner)?.[1];
      switch (ca.t) {
        case "s": {
          const i = Number(decode(v ?? ""));
          if (!Number.isInteger(i) || i < 0 || i >= strings.length) refuse("The workbook is damaged (a cell points at a missing shared string).");
          value = strings[i];
          break;
        }
        case "inlineStr": value = textOf(new RegExp(`<${NS}is\\b[^>]*?>([\\s\\S]*?)</${NS}is>`).exec(inner)?.[1] ?? ""); break;
        case "b": value = decode(v ?? "") === "1" ? "TRUE" : "FALSE"; break;
        case "e": value = `#ERROR:${decode(v ?? "")}`; break;
        case "str": value = decode(v ?? ""); break; // a formula's text result
        default: value = plainNumber(decode(v ?? "")); // a number, or a formula's numeric result
      }
      if (value.length > MAX_CELL_CHARS) refuse(`A cell on row ${line} is longer than ${MAX_CELL_CHARS.toLocaleString("en")} characters.`);
      while (cells.length < col) cells.push("");
      cells[col] = value;
    }
    rows.push({ line, cells });
  }
  const width = rows.reduce((w, r) => Math.max(w, r.cells.length), 0);
  for (const r of rows) while (r.cells.length < width) r.cells.push("");
  return { name: chosen.name, rows };
}

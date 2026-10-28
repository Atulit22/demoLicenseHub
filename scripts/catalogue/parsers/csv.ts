import type { ParsedSource, RawRecord } from "../types.ts";

/** RFC 4180 reader with quoted fields, embedded newlines, BOM and delimiter detection. */
export function parseCsvRows(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const firstLine = src.split(/\r?\n/, 1)[0] ?? "";
  const delimiter = [",", ";", "\t"].map((d) => [d, firstLine.split(d).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === delimiter) {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim() !== ""));
}

export function parseCsv(text: string, file: string): ParsedSource {
  const rows = parseCsvRows(text);
  const out: ParsedSource = { records: [], issues: [] };
  if (rows.length < 2) {
    out.issues.push({ location: file, message: "CSV needs a header row and at least one data row" });
    return out;
  }
  const header = rows[0].map((h) => h.trim());
  rows.slice(1).forEach((cells, i) => {
    const location = `${file}#row ${i + 2}`;
    if (cells.length > header.length && cells.slice(header.length).some((c) => c.trim())) {
      out.issues.push({ location, message: `row has ${cells.length} cells but the header has ${header.length}; extra cells ignored` });
    }
    const record: RawRecord = {};
    header.forEach((h, c) => {
      if (h) record[h] = cells[c] ?? "";
    });
    out.records.push({ record, location });
  });
  return out;
}

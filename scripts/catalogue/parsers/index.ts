import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import type { ParsedSource, SourceFormat } from "../types.ts";
import { parseCsv } from "./csv.ts";
import { parseHtml } from "./html.ts";
import { parseJson } from "./json.ts";
import { parseXlsx } from "./xlsx.ts";
import { parseXml } from "./xml.ts";

const BY_EXT: Record<string, SourceFormat> = {
  ".json": "json",
  ".csv": "csv",
  ".tsv": "csv",
  ".xml": "xml",
  ".html": "html",
  ".htm": "html",
  ".xlsx": "xlsx",
};

export const detectFormat = (path: string): SourceFormat | null => BY_EXT[extname(path).toLowerCase()] ?? null;

export function parseText(format: SourceFormat, text: string, file: string): ParsedSource {
  switch (format) {
    case "json":
      return parseJson(text, file);
    case "csv":
      return parseCsv(text, file);
    case "xml":
      return parseXml(text, file);
    case "html":
      return parseHtml(text, file);
    case "xlsx":
      return parseXlsx(file);
  }
}

/** Parses one file, or every matching file in a directory (e.g. a folder of saved pages). */
export function parseSource(path: string, format: SourceFormat | "auto"): { format: SourceFormat; parsed: ParsedSource } {
  const files = statSync(path).isDirectory()
    ? readdirSync(path)
        .sort()
        .map((f) => join(path, f))
        .filter((f) => statSync(f).isFile())
    : [path];
  const fmt = format === "auto" ? detectFormat(files[0] ?? path) : format;
  if (!fmt) throw new Error(`cannot detect the format of ${path}; pass --format json|csv|xml|html|xlsx`);
  const parsed: ParsedSource = { records: [], issues: [] };
  for (const f of files.filter((f) => format !== "auto" || detectFormat(f) === fmt)) {
    const one = parseText(fmt, fmt === "xlsx" ? "" : readFileSync(f, "utf8"), basename(f));
    parsed.records.push(...one.records);
    parsed.issues.push(...one.issues);
  }
  return { format: fmt, parsed };
}

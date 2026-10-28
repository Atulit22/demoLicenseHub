import type { ParsedSource } from "../types.ts";

/**
 * XLSX is not implemented yet: reading it needs a zip + spreadsheet-XML reader, and the real
 * export format is not known. Until it is, export the sheet as CSV (UTF-8) and import that.
 */
export function parseXlsx(file: string): ParsedSource {
  return {
    records: [],
    issues: [{ location: file, message: "XLSX import is not implemented yet; export the sheet as CSV (UTF-8) and import the CSV" }],
  };
}

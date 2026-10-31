import assert from "node:assert/strict";
import { test } from "node:test";
import { xlsx, zip } from "../testing/xlsxBuilder";
import { MAX_IMPORT_ROWS, parseImport, parseXlsxImport } from "./licenceImport";
import { parseLicenceImport } from "./parse";

// Keys below are obviously synthetic.
const HEAD = ["product", "license_key", "region"];

test("XLSX: header aliases, row numbers that match the sheet, blank rows skipped, region upper-cased", () => {
  const r = parseXlsxImport(xlsx([["SKU", "Licence Key", "Region"], ["P1", "AAAAA-BBBBB-CCCCC", "eu"], [null, null, null], ["P2", "DDDDD-EEEEE-FFFFF", ""]]));
  assert.equal(r.fatal, null);
  assert.deepEqual(r.issues, []);
  assert.deepEqual(r.rows.map((x) => [x.line, x.product, x.key, x.region]), [[2, "P1", "AAAAA-BBBBB-CCCCC", "EU"], [4, "P2", "DDDDD-EEEEE-FFFFF", null]]);
});

test("XLSX: inline strings, a chosen product for a sheet without a product column, numbers read as plain text", () => {
  const r = parseXlsxImport(xlsx([["license_key"], ["ONLY-KEY-000001"], [123456789]], { inline: true }), "my-product");
  assert.equal(r.fatal, null);
  assert.deepEqual(r.rows.map((x) => [x.product, x.key]), [["my-product", "ONLY-KEY-000001"], ["my-product", "123456789"]]);
});

test("XLSX: bad rows are reported by sheet row, good rows still parse", () => {
  const r = parseXlsxImport(xlsx([HEAD, ["P1", "short", ""], ["P1", "GOOD-KEY-12345", "XX"], ["", "GOOD-KEY-67890", ""], ["P1", "GOOD-KEY-11111", "WW"]]));
  assert.deepEqual(r.rows.map((x) => x.line), [5]);
  assert.deepEqual(r.issues.map((x) => x.line), [2, 3, 4]);
});

test("XLSX: a hidden first sheet is skipped and the first visible one is read", () => {
  const r = parseXlsxImport(xlsx([HEAD, ["P1", "VISIBLE-KEY-0001", ""]], { hiddenFirst: true }));
  assert.equal(r.fatal, null);
  assert.equal(r.rows.length, 1);
});

test("XLSX: unreadable or unexpected files are refused as a whole, with a reason and no rows", () => {
  const good = xlsx([HEAD, ["P1", "GOOD-KEY-000001", ""]]);
  const refused: [string, Buffer, RegExp][] = [
    ["empty", Buffer.alloc(0), /empty/],
    ["plain text", Buffer.from("product,license_key\nP1,GOOD-KEY-000001\n"), /not an \.xlsx/],
    ["legacy xls", Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]), /\.xls/],
    ["truncated", good.subarray(0, 40), /damaged|ZIP/i],
    ["zip, not a workbook", zip([{ name: "a.txt", data: "x" }]), /workbook/],
    ["macros", xlsx([HEAD, ["P1", "GOOD-KEY-000002", ""]], { extra: [{ name: "xl/vbaProject.bin", data: "m" }] }), /acro/],
    ["no recognisable header", xlsx([["name", "serial"], ["x", "y"]]), /columns/],
    ["two key columns", xlsx([["product", "license_key", "key"], ["P1", "GOOD-KEY-000003", "GOOD-KEY-000004"]]), /more than once/],
    ["header only", xlsx([HEAD]), /no rows/],
    ["empty sheet", xlsx([]), /empty/],
  ];
  for (const [name, bytes, why] of refused) {
    const r = parseXlsxImport(bytes);
    assert.match(r.fatal ?? "", why, name);
    assert.deepEqual([r.rows.length, r.issues.length], [0, 0], name);
  }
});

test("XLSX: more rows than the limit is refused rather than truncated", () => {
  const rows = Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => ["P1", `ROWLIMIT-KEY-${i}`, ""]);
  assert.match(parseXlsxImport(xlsx([HEAD, ...rows])).fatal ?? "", /at most/);
  assert.equal(parseXlsxImport(xlsx([HEAD, ...rows.slice(0, MAX_IMPORT_ROWS)])).fatal, null);
});

test("CSV: two columns that both mean 'key' are refused, and a workbook sent as CSV is named as such", () => {
  assert.match(parseImport("product,license_key,key\nP1,AAAAAA-1,BBBBBB-2\n", "csv").fatal ?? "", /more than once/);
  assert.match(parseImport("PK\u0003\u0004binary", "csv").fatal ?? "", /XLSX/);
});

test("request parser: xlsx takes contentBase64 only, csv and txt take content only", () => {
  const ok = parseLicenceImport({ mode: "preview", format: "xlsx", contentBase64: "AAAA" });
  assert.equal(ok.ok, true);
  const bad: unknown[] = [
    { mode: "preview", format: "xlsx" },
    { mode: "preview", format: "xlsx", contentBase64: "" },
    { mode: "preview", format: "xlsx", contentBase64: "AAA" },
    { mode: "preview", format: "xlsx", contentBase64: "AA!A" },
    { mode: "preview", format: "xlsx", contentBase64: "A".repeat(2_900_004) },
    { mode: "preview", format: "xlsx", contentBase64: "AAAA", content: "x" },
    { mode: "preview", format: "csv", content: "x", contentBase64: "AAAA" },
    { mode: "preview", format: "xls", contentBase64: "AAAA" },
    { mode: "preview", format: "csv" },
  ];
  for (const b of bad) assert.equal(parseLicenceImport(b).ok, false, JSON.stringify(b).slice(0, 80));
});

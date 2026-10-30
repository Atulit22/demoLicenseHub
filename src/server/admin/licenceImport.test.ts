import assert from "node:assert/strict";
import { test } from "node:test";
import { maskKey, parseImport, readCsv } from "./licenceImport";

// Keys below are obviously synthetic.

test("CSV: header aliases, BOM, CRLF, quoted fields and an optional region", () => {
  const csv = '﻿product,License Key,region\r\n"Test, Pro",AAAAA-BBBBB-CCCCC,eu\r\nTEST-SKU,DDDDD-EEEEE-FFFFF,\r\n';
  const r = parseImport(csv, "csv");
  assert.equal(r.fatal, null);
  assert.deepEqual(r.issues, []);
  assert.deepEqual(r.rows.map((x) => [x.line, x.product, x.region]), [[2, "Test, Pro", "EU"], [3, "TEST-SKU", null]]);
});

test("CSV: bad rows are reported with their line, good rows still parse", () => {
  const r = parseImport("product,license_key,region\nP1,short,\nP1,GOOD-KEY-12345,XX\n,GOOD-KEY-67890,\nP1,GOOD-KEY-11111,WW\n", "csv");
  assert.deepEqual(r.rows.map((x) => x.line), [5]);
  assert.deepEqual(r.issues.map((x) => x.line), [2, 3, 4]);
  assert.match(r.issues[1].reason, /region/);
  assert.match(r.issues[2].reason, /product/);
});

test("CSV without the needed columns is refused as a whole", () => {
  assert.match(parseImport("name,serial\nx,y\n", "csv").fatal ?? "", /columns/);
  assert.match(parseImport("", "csv").fatal ?? "", /empty/);
});

test("TXT: one key per line, blank lines ignored, the product is required", () => {
  assert.match(parseImport("AAAAAA-1\n", "txt").fatal ?? "", /product/);
  const r = parseImport("AAAAAA-1\n\n BBBBBB-2 \nbad key\n", "txt", "TEST-SKU");
  assert.deepEqual(r.rows.map((x) => [x.line, x.key]), [[1, "AAAAAA-1"], [3, "BBBBBB-2"]]);
  assert.deepEqual(r.issues.map((x) => x.line), [4]);
});

test("a file over the row limit is refused rather than truncated", () => {
  const lines = Array.from({ length: 5001 }, (_, i) => `KEY-NUMBER-${i}`).join("\n");
  assert.match(parseImport(lines, "txt", "P").fatal ?? "", /at most/);
});

test("masking shows at most the last four characters", () => {
  assert.equal(maskKey("ABCDE-12345-FGHIJ"), "••••GHIJ");
  assert.equal(maskKey("short"), "••••");
  assert.equal(readCsv('a,"b ""q"" c"\n1,2').length, 2);
});

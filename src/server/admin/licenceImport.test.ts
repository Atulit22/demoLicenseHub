import assert from "node:assert/strict";
import { test } from "node:test";
import { maskKey, parseExpiry, parseImport, readCsv } from "./licenceImport";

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

// ---------- supplier-confirmed expiry (business rule D-10) ----------

test("expiry: a full timestamp is read as the exact UTC instant it names, with or without seconds and with an offset", () => {
  assert.equal((parseExpiry("2027-03-01T00:00:00Z") as { at: Date }).at.toISOString(), "2027-03-01T00:00:00.000Z");
  assert.equal((parseExpiry("2027-03-01T10:30Z") as { at: Date }).at.toISOString(), "2027-03-01T10:30:00.000Z");
  assert.equal((parseExpiry("2027-03-01T02:00:00+02:00") as { at: Date }).at.toISOString(), "2027-03-01T00:00:00.000Z");
  assert.equal((parseExpiry("2027-03-01T00:00:00.250Z") as { at: Date }).at.toISOString(), "2027-03-01T00:00:00.250Z");
});

test("expiry: a bare date, a missing zone, an impossible date or a silly year is refused, never guessed", () => {
  for (const bad of ["2027-03-01", "2027-03-01T00:00:00", "01/03/2027", "2027-02-30T00:00:00Z", "2027-13-01T00:00:00Z", "2027-03-01T24:00:00Z", "2027-03-01T00:60:00Z", "2027-03-01T00:00:00+25:00", "2999-01-01T00:00:00Z", "", "soon"]) {
    assert.ok("error" in parseExpiry(bad), bad);
  }
});

test("CSV: expires and expiry_ref columns are read per row; a row without one has no expiry; a bad expiry skips only that row", () => {
  const csv = "product,license_key,expires,expiry_ref\nP1,AAAAA-BBBBB-CCCCC,2027-03-01T00:00:00Z,INV-77\nP1,DDDDD-EEEEE-FFFFF,,\nP1,GGGGG-HHHHH-IIIII,2027-03-01,INV-77\nP1,JJJJJ-KKKKK-LLLLL,,INV-78\n";
  const r = parseImport(csv, "csv");
  assert.equal(r.fatal, null);
  assert.deepEqual(r.rows.map((x) => [x.line, x.expiresAt?.toISOString() ?? null, x.expiryRef]), [[2, "2027-03-01T00:00:00.000Z", "INV-77"], [3, null, null]]);
  assert.deepEqual(r.issues.map((i) => i.line), [4, 5]);
  assert.match(r.issues[0].reason, /full UTC timestamp/);
  assert.match(r.issues[1].reason, /without an expiry/);
});

test("CSV: an expiry_ref column without an expires column, or either column twice, refuses the whole file", () => {
  assert.match(parseImport("product,license_key,expiry_ref\nP1,AAAAA-BBBBB-CCCCC,INV-1\n", "csv").fatal ?? "", /no expires column/);
  assert.match(parseImport("product,license_key,expires,expiry\nP1,AAAAA-BBBBB-CCCCC,2027-03-01T00:00:00Z,2027-03-01T00:00:00Z\n", "csv").fatal ?? "", /expires column more than once/);
});

test("TXT and files without the columns carry no expiry", () => {
  assert.deepEqual(parseImport("AAAAA-BBBBB-CCCCC\n", "txt", "P1").rows.map((x) => [x.expiresAt, x.expiryRef]), [[null, null]]);
  assert.deepEqual(parseImport("product,license_key\nP1,AAAAA-BBBBB-CCCCC\n", "csv").rows.map((x) => [x.expiresAt, x.expiryRef]), [[null, null]]);
});

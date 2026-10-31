import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { normaliseHeader, PRODUCT_FIELDS, suggestMapping, templateCsv } from "../../lib/admin/productImportFields";
import { xlsx } from "../testing/xlsxBuilder";
import { checkMapping, findDuplicatesInFile, inspect, MAX_PRODUCT_ROWS, parseRows, readTable, SpreadsheetError } from "./productImport";

const csv = (...lines: string[]) => lines.join("\n");
const HEAD = "name,slug,publisher,category";
const parse = (text: string, mapping = suggestMapping(readTable("csv", { text }).headers).mapping) => parseRows(readTable("csv", { text }), mapping);
const msg = (fn: () => unknown) => { try { fn(); return null; } catch (e) { return e instanceof SpreadsheetError ? e.message : `UNEXPECTED ${String(e)}`; } };

test("headers map to fields only by exact normalised name or a documented alias; nothing else is guessed", () => {
  const s = suggestMapping(["Product Name", "SLUG", "Brand", "Category ", "Term (months)", "Selling-Price", "Notes", "Описание", "", "Internal ID"]);
  assert.deepEqual(s.mapping, { name: "Product Name", slug: "SLUG", publisher: "Brand", category: "Category ", termMonths: "Term (months)", sellingPrice: "Selling-Price" });
  assert.deepEqual(s.ignored, ["Notes", "Описание", "Internal ID"]);
  assert.deepEqual(s.problems, []);
  assert.equal(normaliseHeader("  Term (Months)  "), "term_months");
});

test("two columns for one field, or one name twice, is reported, never silently chosen", () => {
  const two = suggestMapping(["name", "product", "slug", "publisher", "category"]);
  assert.equal(two.problems.length, 1);
  assert.match(two.problems[0], /"name" and "product" both look like "Name"/);
  const same = suggestMapping(["Name", "name ", "slug"]);
  assert.match(same.problems.join(), /same name/);
});

test("the template is a valid file for the importer itself", () => {
  const table = readTable("csv", { text: templateCsv() });
  assert.deepEqual(table.headers, PRODUCT_FIELDS.map((f) => f.column));
  assert.equal(table.rows.length, 2);
  const rows = parseRows(table, suggestMapping(table.headers).mapping);
  assert.deepEqual(rows.map((r) => r.errors), [[], []]);
});

test("a file is read as a table: a byte-order mark is tolerated, quoted commas and line breaks survive, blank rows are skipped", () => {
  const t = readTable("csv", { text: `﻿${HEAD}\r\n"A, B","a-b",pub,cat\r\n\r\n"line1\nline2",c-d,pub,cat\r\n` });
  assert.deepEqual(t.headers, ["name", "slug", "publisher", "category"]);
  assert.deepEqual(t.rows.map((r) => r.cells[0]), ["A, B", "line1\nline2"]);
});

test("unusable files are refused with a message: empty, no products, binary, spreadsheet sent as CSV, too many rows, legacy xls, not a workbook", () => {
  assert.match(msg(() => readTable("csv", { text: "" }))!, /empty/);
  assert.match(msg(() => readTable("csv", { text: "   \n " }))!, /empty/);
  assert.match(msg(() => readTable("csv", { text: HEAD }))!, /no products/);
  assert.match(msg(() => readTable("csv", { text: "PK\u0003\u0004binary" }))!, /XLSX/);
  assert.match(msg(() => readTable("csv", { text: "a,b\u0000\n1,2" }))!, /CSV text file/);
  assert.match(msg(() => readTable("csv", { text: ",,,\n1,2,3,4" }))!, /header row/);
  const many = csv(HEAD, ...Array.from({ length: MAX_PRODUCT_ROWS + 1 }, (_, i) => `n${i},s-${i},p,c`));
  assert.match(msg(() => readTable("csv", { text: many }))!, /limit is 1,000/);
  assert.equal(msg(() => readTable("csv", { text: csv(HEAD, ...Array.from({ length: MAX_PRODUCT_ROWS }, (_, i) => `n${i},s-${i},p,c`)) })), null);
  assert.match(msg(() => readTable("xlsx", { bytes: Buffer.from("a,b\n1,2") }))!, /not an \.xlsx/);
  assert.match(msg(() => readTable("xlsx", { bytes: Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), Buffer.alloc(40)]) }))!, /old binary/);
});

test("a workbook becomes the same table a CSV would, including the header", () => {
  const t = readTable("xlsx", { bytes: xlsx([["name", "slug", "publisher", "category", "term"], ["A", "a-a", "p", "c", 12], [null, null, null, null, null], ["B", "b-b", "p", "c", null]], { sheetName: "Data" }) });
  assert.equal(t.sheetName, "Data");
  assert.deepEqual(t.headers, ["name", "slug", "publisher", "category", "term"]);
  assert.deepEqual(t.rows.map((r) => r.cells), [["A", "a-a", "p", "c", "12"], ["B", "b-b", "p", "c", ""]]);
  assert.deepEqual(inspect(t).mapping, { name: "name", slug: "slug", publisher: "publisher", category: "category", termMonths: "term" });
});

test("the real Excel workbook is mapped and validated end to end (headers with spaces and brackets, formula price, unknown column)", () => {
  const t = readTable("xlsx", { bytes: readFileSync(join(process.cwd(), "fixtures", "products", "excel-products.xlsx")) });
  const i = inspect(t);
  assert.deepEqual(i.ignored, ["Notes"]);
  assert.deepEqual(i.problems, []);
  assert.equal(i.rowCount, 5);
  const rows = parseRows(t, i.mapping);
  assert.deepEqual(rows.map((r) => r.errors), [[], [], [], [], []]);
  const [a, b, , d, e] = rows.map((r) => r.row!);
  assert.deepEqual([a.name, a.sku, a.description, a.platforms, a.licenceType, a.region, a.price?.sellingPriceCents, a.price?.listPriceCents, a.price?.currency, a.shortDescription], ["Excel Suite Pro 2026", "XL-0001", "Line one\nLine two", ["Windows", "macOS"], "perpetual", "EU", 4990, 7990, "EUR", "Café – résumé ✓ ünïcode"]);
  assert.deepEqual([b.licenceType, b.termMonths, b.region, b.price?.sellingPriceCents, b.price?.listPriceCents], ["subscription", 12, "WW", 4800, 6000]);
  assert.equal(d.name, 'Quote & <Special> "chars"');
  assert.equal(e.sku, "12345");
});

test("mapping from the client is checked against the real headers: unknown fields and columns, a column used twice, a missing required field", () => {
  const t = readTable("csv", { text: csv("Name,Slug,Pub,Cat,Extra", "A,a-a,p,c,x") });
  const ok = checkMapping(t, { name: "Name", slug: "Slug", publisher: "Pub", category: "Cat", sku: null, region: "" });
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.mapping, { name: "Name", slug: "Slug", publisher: "Pub", category: "Cat" });
  const bad = checkMapping(t, { name: "Name", slug: "Name", publisher: "Nope", category: "Cat", bogus: "Extra" });
  assert.deepEqual(bad.problems, [`The column "Name" is mapped to both "name" and "slug".`, `The file has no column "Nope".`, `"bogus" is not a product field.`, `The required field "Slug" is not mapped to a column.`, `The required field "Publisher" is not mapped to a column.`]);
  assert.match(checkMapping(t, undefined).problems.join(), /mapping is missing/);
  assert.match(checkMapping(readTable("csv", { text: csv("Name,name,Slug,Pub,Cat", "A,b,a-a,p,c") }), { name: "Name", slug: "Slug", publisher: "Pub", category: "Cat" }).problems.join(), /same name/);
});

test("a row is validated by the same rules as the single-product form; every problem is named", () => {
  const long = "x".repeat(161);
  const results = parse(csv(HEAD + ",sku,licence_type,term_months,region,platforms,variant_label",
    "Good,good,pub,cat,SKU-1,perpetual,,EU,Windows|macOS,1 device",
    `${long},long-name,pub,cat,,,,,,`,
    "Bad Slug,Bad_Slug,pub,cat,,,,,,",
    ",no-name,pub,cat,,,,,,",
    "No Pub,no-pub,,cat,,,,,,",
    "Bad SKU,bad-sku,pub,cat,has space,,,,,",
    "Bad Type,bad-type,pub,cat,,lifetime,,,,",
    "Bad Term,bad-term,pub,cat,,,0,,,",
    "Big Term,big-term,pub,cat,,,601,,,",
    "Bad Region,bad-region,pub,cat,,,,MARS,,",
    "Many,many,pub,cat,,,,,a;b;c;d;e;f;g;h;i;j;k,",
    "Ctl\u0001,ctl,pub,cat,,,,,,"));
  const by = (slug: string) => results.find((r) => r.label.includes(`(${slug})`) || r.label.startsWith(slug));
  assert.deepEqual(results[0].errors, []);
  assert.deepEqual(results[0].row?.platforms, ["Windows", "macOS"]);
  assert.match(results[1].errors.join(), /Name must be up to 160 characters \(it has 161\)/);
  assert.match(results[2].errors.join(), /Slug may only contain lower-case letters/);
  assert.match(results[3].errors.join(), /Name is required/);
  assert.match(results[4].errors.join(), /Publisher is required/);
  assert.match(results[5].errors.join(), /SKU may contain letters/);
  assert.match(results[6].errors.join(), /Licence type "lifetime" is not one of/);
  assert.match(results[7].errors.join(), /Term \(months\) must be a whole number from 1 to 600/);
  assert.match(results[8].errors.join(), /from 1 to 600 \(it is "601"\)/);
  assert.match(results[9].errors.join(), /Region "MARS" is not one of EU, DACH, UK, US, APAC, WW/);
  assert.match(results[10].errors.join(), /Platforms must be up to 10/);
  assert.match(results[11].errors.join(), /control character/);
  assert.ok(results.slice(1).every((r) => !r.row), "an invalid row yields no importable record");
  void by;
});

test("whitespace and case are normalised without changing meaning; empty means not stated; line breaks in a description are kept", () => {
  const [r] = parse(`name,slug,publisher,category,variant_label,short_description,description,licence_type,region\n"  Spaced   Out  ",spaced-out, pub , cat ,"  ",,"a\r\nb\r\n\r\nc","Second Hand", uk `);
  assert.deepEqual(r.errors, []);
  assert.deepEqual([r.row!.name, r.row!.publisher, r.row!.category, r.row!.variantLabel, r.row!.shortDescription, r.row!.description, r.row!.licenceType, r.row!.region], ["Spaced Out", "pub", "cat", null, null, "a\nb\n\nc", "second_hand", "UK"]);
});

test("prices: decimals only, a currency is required, list must exceed selling, nothing is rounded for you", () => {
  const P = "name,slug,publisher,category,selling_price,list_price,currency,tax_inclusive";
  const rows = parse(csv(P,
    "A,a-a,p,c,49.90,79.90,EUR,true",
    "B,b-b,p,c,49,,eur,",
    "C,c-c,p,c,1.999,,EUR,",
    "D,d-d,p,c,1.250,,EUR,",
    "E,e-e,p,c,49.90,,,",
    "F,f-f,p,c,49.90,40,EUR,",
    "G,g-g,p,c,\"1,250.00\",,EUR,",
    "H,h-h,p,c,10,,EUR,maybe",
    "I,i-i,p,c,-5,,EUR,",
    "J,j-j,p,c,,,EUR,"));
  assert.deepEqual(rows[0].row?.price, { currency: "EUR", referencePriceCents: null, sellingPriceCents: 4990, listPriceCents: 7990, taxInclusive: true });
  assert.deepEqual(rows[1].row?.price, { currency: "EUR", referencePriceCents: null, sellingPriceCents: 4900, listPriceCents: null, taxInclusive: false });
  assert.match(rows[2].errors.join(), /Selling price "1.999" is not an amount/);
  assert.match(rows[3].errors.join(), /not an amount/);
  assert.match(rows[4].errors.join(), /needs a three-letter currency/);
  assert.ok(rows[5].errors.length > 0 && !rows[5].row);
  assert.match(rows[6].errors.join(), /no thousands separators/);
  assert.match(rows[7].errors.join(), /must be true or false/);
  assert.match(rows[8].errors.join(), /not an amount/);
  assert.deepEqual([rows[9].errors, rows[9].row?.price], [[], null], "a currency alone is harmless");
});

test("image references must be https and carry no credentials; they are references, not uploads", () => {
  const rows = parse(csv("name,slug,publisher,category,image_url,image_alt",
    "A,a-a,p,c,https://img.example.test/a.png,A box",
    "B,b-b,p,c,http://img.example.test/a.png,",
    "C,c-c,p,c,https://user:pw@img.example.test/a.png,",
    "D,d-d,p,c,javascript:alert(1),",
    "E,e-e,p,c,not a url,"));
  assert.deepEqual(rows[0].row?.image, { url: "https://img.example.test/a.png", alt: "A box" });
  assert.ok(rows.slice(1).every((r) => /Image URL must be an https address/.test(r.errors.join()) && !r.row));
});

test("duplicates inside the file are found by slug (case-insensitive) and SKU; the first row wins and nothing is merged", () => {
  const results = parse(csv(HEAD + ",sku", "A,dup-slug,p,c,SKU-A", "B,DUP-SLUG,p,c,", "C,other,p,c,sku-a", "D,fine,p,c,SKU-D"));
  // slugs must be lower case, so the second row is invalid on its own; use a valid repeat for the slug case
  assert.match(results[1].errors.join(), /lower-case/);
  const again = parse(csv(HEAD + ",sku", "A,dup-slug,p,c,SKU-A", "B,dup-slug,p,c,", "C,other,p,c,sku-a", "D,fine,p,c,SKU-D"));
  const dups = findDuplicatesInFile(again);
  assert.deepEqual([...dups.entries()].map(([line, why]) => [line, why]), [[3, `The slug "dup-slug" already appears on line 2.`], [4, `The SKU "sku-a" already appears on line 2.`]]);
});

test("unmapped columns are not read: a value in an ignored column cannot reach the product", () => {
  const t = readTable("csv", { text: csv("name,slug,publisher,category,secret", "A,a-a,p,c,TOPSECRET") });
  const rows = parseRows(t, { name: "name", slug: "slug", publisher: "publisher", category: "category" });
  assert.equal(JSON.stringify(rows).includes("TOPSECRET"), false);
});

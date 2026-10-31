import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { deflateRawSync } from "node:zlib";
import { xlsx, xlsxWithSheetXml, zip } from "../testing/xlsxBuilder";
import { MAX_XLSX_BYTES, readXlsx, SpreadsheetError } from "./xlsx";

const refused = (buf: Buffer, pattern: RegExp) => assert.throws(() => readXlsx(buf), (e: unknown) => e instanceof SpreadsheetError && pattern.test(e.message));
const cells = (buf: Buffer) => readXlsx(buf).rows.map((r) => r.cells);

test("a workbook with shared strings, numbers, booleans and gaps reads as rows of text, padded to the widest row", () => {
  const out = readXlsx(xlsx([["name", "price", "ok"], ["Alpha", 49.9, true], ["Beta", null, false], ["Gamma"]], { sheetName: "Products" }));
  assert.equal(out.name, "Products");
  assert.deepEqual(out.rows.map((r) => r.cells), [["name", "price", "ok"], ["Alpha", "49.9", "TRUE"], ["Beta", "", "FALSE"], ["Gamma", "", ""]]);
  assert.deepEqual(out.rows.map((r) => r.line), [1, 2, 3, 4]);
});

test("inline strings, entities, rich-text runs, phonetic runs and formula results are read; entities are never expanded beyond the predefined five", () => {
  const sheet = `<worksheet><sheetData><row r="1">
    <c r="A1" t="inlineStr"><is><t>Fish &amp; Chips &lt;1&gt; &quot;q&quot; &apos;a&apos; &#233; &#x2713;</t></is></c>
    <c r="B1" t="s"><v>0</v></c>
    <c r="C1" t="str"><f>A1&amp;"x"</f><v>cached text</v></c>
    <c r="D1"><f>ROUND(40*1.2,2)</f><v>48</v></c>
    <c r="E1" t="inlineStr"><is><t>&xxe;</t></is></c>
    <c r="F1" t="e"><v>#N/A</v></c>
  </row></sheetData></worksheet>`;
  const shared = `<sst><si><r><t>Rich </t></r><r><rPr><b/></rPr><t>text</t></r><rPh sb="0" eb="1"><t>PHONETIC</t></rPh></si></sst>`;
  assert.deepEqual(cells(xlsxWithSheetXml(sheet, shared))[0], [`Fish & Chips <1> "q" 'a' é ✓`, "Rich text", "cached text", "48", "&xxe;", "#ERROR:#N/A"]);
});

test("cells are placed by their address, so empty cells in the middle keep their column", () => {
  const sheet = `<worksheet><sheetData><row r="3"><c r="B3" t="inlineStr"><is><t>b</t></is></c><c r="D3" t="inlineStr"><is><t>d</t></is></c></row><row r="5"><c r="A5" t="inlineStr"><is><t>a</t></is></c></row></sheetData></worksheet>`;
  const out = readXlsx(xlsxWithSheetXml(sheet));
  assert.deepEqual(out.rows, [{ line: 3, cells: ["", "b", "", "d"] }, { line: 5, cells: ["a", "", "", ""] }]);
});

test("the first VISIBLE sheet is the one read", () => {
  assert.deepEqual(cells(xlsx([["only"]], { hiddenFirst: true })), [["only"]]);
});

test("a real workbook written by Microsoft Excel (synthetic data) reads correctly: first sheet only, unicode, formula result, numbers, special characters", () => {
  const out = readXlsx(readFileSync(join(process.cwd(), "fixtures", "products", "excel-products.xlsx")));
  assert.equal(out.name, "Products");
  const rows = out.rows.map((r) => r.cells);
  assert.equal(rows.length, 6);
  assert.deepEqual(rows[0].slice(0, 6), ["Product Name", "Slug", "Publisher", "Category", "Variant Label", "SKU"]);
  assert.deepEqual([rows[1][0], rows[1][1], rows[1][5], rows[1][6], rows[1][7], rows[1][8]], ["Excel Suite Pro 2026", "excel-suite-pro-2026", "XL-0001", "Café – résumé ✓ ünïcode", "Line one\r\nLine two", "Windows;macOS"]); // the reader returns the cell as written; row validation normalises line breaks
  assert.deepEqual([rows[1][12], rows[1][13], rows[1][14]], ["49.9", "79.9", "EUR"]);
  assert.deepEqual([rows[2][10], rows[2][12], rows[2][13]], ["12", "48", "60"], "a formula is read as its cached result");
  assert.equal(rows[4][0], 'Quote & <Special> "chars"');
  assert.equal(rows[5][5], "12345");
  assert.equal(rows.flat().includes("not the products sheet"), false, "the second sheet is not read");
});

test("things that are not a readable .xlsx are refused with a message, never guessed at", () => {
  refused(Buffer.alloc(0), /empty/);
  refused(Buffer.from("name,slug\nx,y\n"), /not an \.xlsx|ZIP/);
  refused(Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(100)]), /old binary \.xls/);
  refused(zip([{ name: "hello.txt", data: "hi" }]), /not an Excel workbook/);
  refused(zip([{ name: "xl/workbook.xml", data: "<workbook/>" }, { name: "xl/vbaProject.bin", data: "x" }]), /Macro/);
  refused(zip([{ name: "xl/workbook.xml", data: "<workbook/>" }], { zip64Marker: true }), /ZIP64/);
  refused(zip([{ name: "xl/workbook.xml", data: "<workbook/>", flags: 1 }]), /password|Encrypted/);
  refused(xlsx([["a"]]).subarray(0, 120), /damaged|ZIP/);
  refused(zip([{ name: "xl/workbook.xml", data: `<workbook xmlns:r="x"><sheets><sheet name="S" state="hidden" r:id="rId1"/></sheets></workbook>` }, { name: "xl/_rels/workbook.xml.rels", data: `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>` }]), /no visible worksheet/);
  refused(zip([{ name: "xl/workbook.xml", data: `<workbook xmlns:r="x"><sheets><sheet name="S" r:id="rId1"/></sheets></workbook>` }, { name: "xl/_rels/workbook.xml.rels", data: `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>` }]), /could not be found/);
  refused(xlsxWithSheetXml(`<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>7</v></c></row></sheetData></worksheet>`, "<sst/>"), /missing shared string/);
});

test("damaged or hostile packages cannot exhaust memory or slip through: a zip bomb, a lying size header, a bad checksum", () => {
  const bomb = zip([
    { name: "xl/workbook.xml", data: `<workbook xmlns:r="x"><sheets><sheet name="S" r:id="rId1"/></sheets></workbook>` },
    { name: "xl/_rels/workbook.xml.rels", data: `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>` },
    { name: "xl/worksheets/sheet1.xml", data: Buffer.alloc(60 * 1024 * 1024, 0x20), declaredSize: 1000 },
  ]);
  assert.ok(bomb.length < 200_000, `the bomb is tiny on disk (${bomb.length} bytes)`);
  refused(bomb, /damaged or unpacks to more than/);
  // declared size larger than the cap is refused before anything is inflated
  refused(zip([{ name: "xl/workbook.xml", data: "<workbook/>", declaredSize: 50 * 1024 * 1024 }]), /larger than 20 MB/);
  // the header claims a size that is not the real one
  refused(xlsx([["a"]], { extra: [] }).length ? zip([{ name: "xl/workbook.xml", data: "<workbook><sheets/></workbook>", declaredSize: 3 }]) : Buffer.alloc(0), /does not match|damaged/);
  // right size, wrong checksum
  refused(zip([{ name: "xl/workbook.xml", data: "<workbook/>", declaredCrc: 12345 }]), /checksum/);
  // a file bigger than the upload cap
  refused(Buffer.concat([xlsx([["a"]]), Buffer.alloc(MAX_XLSX_BYTES)]), /larger than 2 MB/);
});

test("a sheet with too many rows is refused, and cells beyond the column limit are ignored", () => {
  const many = Array.from({ length: 20_001 }, () => ["x"]);
  refused(xlsx(many), /more than 20,000 rows/);
  const wide = `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>keep</t></is></c><c r="ZZ1" t="inlineStr"><is><t>drop</t></is></c></row></sheetData></worksheet>`;
  assert.deepEqual(cells(xlsxWithSheetXml(wide)), [["keep"]]);
  const long = `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${"x".repeat(10_001)}</t></is></c></row></sheetData></worksheet>`;
  refused(xlsxWithSheetXml(long), /longer than/);
});

test("stored (uncompressed) parts are read too", () => {
  const sheet = `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>stored</t></is></c></row></sheetData></worksheet>`;
  const buf = zip([
    { name: "xl/workbook.xml", data: `<workbook xmlns:r="x"><sheets><sheet name="S" r:id="rId1"/></sheets></workbook>`, method: 0 },
    { name: "xl/_rels/workbook.xml.rels", data: `<Relationships><Relationship Id="rId1" Target="/xl/worksheets/sheet1.xml"/></Relationships>`, method: 0 },
    { name: "xl/worksheets/sheet1.xml", data: sheet, method: 0 },
  ]);
  assert.deepEqual(cells(buf), [["stored"]]);
  void deflateRawSync;
});

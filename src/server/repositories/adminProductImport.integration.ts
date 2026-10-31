// Bulk product import against real PostgreSQL, through the real admin API handlers with real sessions. All data is
// synthetic. The XLSX cases use a workbook written by Microsoft Excel (fixtures/products) and workbooks built in the test.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { buildAdminApi } from "../admin/api";
import type { Session } from "../auth/types";
import { setCatalogueRepository } from "../../lib/catalogue/source";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { adminSession, customerSession, ENABLED_ENV, SITE, testDeps } from "../testing/fixtures";
import { xlsx } from "../testing/xlsxBuilder";
import { createProduct, updateProduct } from "./adminCatalogue";
import { createStorefrontRepository } from "./storefrontCatalogue";

let t: TestDatabase;
before(async () => {
  t = await startTestDatabase();
});
after(async () => {
  setCatalogueRepository(null);
  await t.stop();
});

const ACTOR = { adminId: "test-admin", adminEmail: "admin@example.test", correlationId: null };
const restrictedAdmin: Session = { kind: "admin", id: "test-admin", role: "admin" }; // catalogue:write, but not pricing:write or catalogue:delete
let pubId = "";
let catId = "";
let subId = "";

beforeEach(async () => {
  await t.reset();
  await t.db.adminUser.create({ data: { id: "test-admin", email: "admin@example.test", name: "Test Admin", role: "super_admin", status: "active", passwordHash: "x" } });
  const pub = await t.db.publisher.create({ data: { slug: "test-publisher", name: "Test Publisher" } });
  const cat = await t.db.category.create({ data: { slug: "test-category", name: "Test Category" } });
  const sub = await t.db.subcategory.create({ data: { slug: "test-sub", name: "Test Sub", categoryId: cat.id } });
  await t.db.category.create({ data: { slug: "other-category", name: "Other Category" } });
  pubId = pub.id;
  catId = cat.id;
  subId = sub.id;
});

type Sess = Session | null;
const api = (session: Sess = adminSession()) => buildAdminApi(testDeps(t.db, { session, env: { ...ENABLED_ENV } }) as never);
const post = (body: unknown, session: Sess = adminSession()) =>
  api(session).productImportPost(new Request(`${SITE}/api/admin/product-imports`, { method: "POST", headers: { "content-type": "application/json", origin: SITE }, body: JSON.stringify(body) }));
const json = async (res: Response) => JSON.parse(await res.text());
const HEAD = ["name", "slug", "publisher", "category"];
const MAP = { name: "name", slug: "slug", publisher: "publisher", category: "category" };
const csv = (head: string[], rows: string[][]) => [head.join(","), ...rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(","))].join("\n");
const csvBody = (mode: string, text: string, extra: Record<string, unknown> = {}) => ({ mode, format: "csv", content: text, sourceName: "test.csv", mapping: MAP, ...extra });
const xlsxBody = (mode: string, bytes: Buffer, extra: Record<string, unknown> = {}) => ({ mode, format: "xlsx", contentBase64: bytes.toString("base64"), sourceName: "test.xlsx", mapping: MAP, ...extra });
const products = (n: number, prefix = "p") => Array.from({ length: n }, (_, i) => [`Synthetic ${prefix} ${i}`, `${prefix}-${String(i).padStart(4, "0")}`, "test-publisher", "test-category"]);
const counts = async () => ({ variants: await t.db.productVariant.count(), families: await t.db.productFamily.count(), imports: await t.db.productImport.count(), prices: await t.db.variantPrice.count() });
const NONE = { variants: 0, families: 0, imports: 0, prices: 0 };

test("the test database stores any Unicode text: it is UTF-8, like production must be", async () => {
  assert.equal((await t.sql(`SHOW server_encoding`)).rows[0].server_encoding, "UTF8");
});

test("inspect reads the headers and suggests a mapping; it stores nothing and never maps by guesswork", async () => {
  const text = csv(["Product Name", "SLUG", "Brand", "Category", "Whatever"], [["A", "a-a", "p", "c", "x"]]);
  const res = await post({ mode: "inspect", format: "csv", content: text });
  assert.equal(res.status, 200);
  const { data } = await json(res);
  assert.deepEqual([data.headers, data.rowCount, data.ignored, data.problems], [["Product Name", "SLUG", "Brand", "Category", "Whatever"], 1, ["Whatever"], []]);
  assert.deepEqual(data.mapping, { name: "Product Name", slug: "SLUG", publisher: "Brand", category: "Category" });
  assert.deepEqual(await counts(), NONE);
});

test("a valid CSV imports: products are commercial drafts exactly as the admin's New product makes them, with prices, history and audit", async () => {
  const head = [...HEAD, "variant_label", "sku", "licence_type", "term_months", "region", "selling_price", "list_price", "currency", "platforms"];
  const text = csv(head, [
    ["Import Suite", "import-suite", "test-publisher", "Test Category", "1 device", "IMP-1", "perpetual", "", "EU", "49.90", "79.90", "EUR", "Windows;macOS"],
    ["Import Antivirus", "import-antivirus", "Test Publisher", "test-category", "", "", "subscription", "12", "WW", "", "", "", ""],
    ["Import Plain", "import-plain", "test-publisher", "test-category", "", "", "", "", "", "", "", "", ""],
  ]);
  const mapping = { ...MAP, variantLabel: "variant_label", sku: "sku", licenceType: "licence_type", termMonths: "term_months", region: "region", sellingPrice: "selling_price", listPrice: "list_price", currency: "currency", platforms: "platforms" };
  const preview = await json(await post(csvBody("preview", text, { mapping })));
  assert.deepEqual(preview.data.counts, { rows: 3, ready: 3, invalid: 0, duplicateInFile: 0, alreadyExists: 0, priced: 1 });
  assert.equal(preview.data.sample.length, 3);
  assert.deepEqual(await counts(), NONE, "a preview stores nothing");

  const res = await post(csvBody("commit", text, { mapping }));
  assert.equal(res.status, 201);
  const out = (await json(res)).data;
  assert.deepEqual([out.rowCount, out.created, out.rejected], [3, 3, 0]);

  const v = await t.db.productVariant.findMany({ orderBy: { slug: "asc" }, include: { family: true, prices: true } });
  assert.equal(v.length, 3);
  assert.ok(v.every((x) => x.status === "draft" && x.origin === "commercial" && x.availability === "unknown" && x.importId === out.importId && x.sourceName === "LicenseHub administration"));
  const suite = v.find((x) => x.slug === "import-suite")!;
  assert.deepEqual([suite.sku, suite.variantLabel, suite.licenceType, suite.region, suite.platforms, suite.family.publisherId, suite.family.categoryId], ["IMP-1", "1 device", "perpetual", "EU", ["Windows", "macOS"], pubId, catId]);
  assert.deepEqual(suite.prices.map((p) => [p.currency, p.sellingPriceCents, p.listPriceCents, p.priceBasis, p.taxInclusive]), [["EUR", 4990, 7990, "licensehub", false]]);
  assert.equal(v.find((x) => x.slug === "import-antivirus")!.termMonths, 12);

  const imp = await t.db.productImport.findUniqueOrThrow({ where: { id: out.importId } });
  assert.deepEqual([imp.importedById, imp.importedByEmail, imp.sourceName, imp.format, imp.rowCount, imp.createdCount, imp.rejectedCount, imp.status], ["test-admin", "admin@example.test", "test.csv", "csv", 3, 3, 0, "completed"]);
  assert.deepEqual(imp.mapping, mapping);
  const audit = await t.db.adminAuditLog.findMany({ orderBy: { createdAt: "asc" } });
  assert.deepEqual(["product.create", "price.set", "product.import"].map((a) => audit.filter((x) => x.action === a).length), [3, 1, 1]);
  const summary = audit.find((a) => a.action === "product.import")!;
  assert.deepEqual([summary.entityType, summary.entityId, summary.adminEmail], ["ProductImport", out.importId, "admin@example.test"]);
});

test("an imported product behaves identically to one made with New product: same fixed values, same relations", async () => {
  const made = await createProduct(t.db, ACTOR, { name: "Hand Made", slug: "hand-made", publisherId: pubId, categoryId: catId, subcategoryId: subId, variantLabel: null, shortDescription: null, description: null, platforms: [], licenceType: null, termMonths: null, region: null });
  await post(csvBody("commit", csv([...HEAD, "subcategory"], [["Bulk Made", "bulk-made", "test-publisher", "test-category", "test-sub"]]), { mapping: { ...MAP, subcategory: "subcategory" } }));
  const [a, b] = await Promise.all([
    t.db.productVariant.findUniqueOrThrow({ where: { id: made.id }, include: { family: true } }),
    t.db.productVariant.findUniqueOrThrow({ where: { slug: "bulk-made" }, include: { family: true } }),
  ]);
  const shape = (x: typeof a) => ({ status: x.status, origin: x.origin, availability: x.availability, taxClass: x.taxClass, sourceName: x.sourceName, kind: x.kind, featured: x.featured, bestSeller: x.bestSeller, stock: x.stockQuantity, images: x.images, platforms: x.platforms, family: [x.family.publisherId, x.family.categoryId, x.family.subcategoryId], catalogueIdPrefix: x.catalogueProductId.slice(0, 6) });
  assert.deepEqual(shape(b), shape(a));
  assert.equal((await t.db.productVariant.count({ where: { familyId: b.familyId } })), 1, "a family of its own, like New product");
});

test("a valid XLSX imports: the Excel-authored workbook (unicode, formula price, numeric SKU) and a built one", async () => {
  const bytes = readFileSync(join(process.cwd(), "fixtures", "products", "excel-products.xlsx"));
  const inspected = (await json(await post({ mode: "inspect", format: "xlsx", contentBase64: bytes.toString("base64") }))).data;
  assert.deepEqual([inspected.sheetName, inspected.rowCount, inspected.ignored, inspected.problems], ["Products", 5, ["Notes"], []]);
  const res = await post({ mode: "commit", format: "xlsx", contentBase64: bytes.toString("base64"), sourceName: "excel-products.xlsx", mapping: inspected.mapping });
  assert.equal(res.status, 201);
  const rows = await t.db.productVariant.findMany({ orderBy: { slug: "asc" }, include: { prices: true } });
  assert.deepEqual(rows.map((r) => r.slug), ["excel-antivirus-12m", "excel-minimal-row", "excel-numeric-sku", "excel-special-chars", "excel-suite-pro-2026"]);
  const suite = rows.find((r) => r.slug === "excel-suite-pro-2026")!;
  assert.deepEqual([suite.shortDescription, suite.description, suite.prices[0].sellingPriceCents, suite.prices[0].listPriceCents, suite.images], ["Café – résumé ✓ ünïcode", "Line one\nLine two", 4990, 7990, [{ url: "https://img.example.test/a.png", localPath: null, alt: null, role: "primary", rights: "unverified", rightsRef: null }]]);
  const av = rows.find((r) => r.slug === "excel-antivirus-12m")!;
  assert.deepEqual([av.termMonths, av.licenceType, av.region, av.prices[0].sellingPriceCents], [12, "subscription", "WW", 4800]);
  assert.equal(rows.find((r) => r.slug === "excel-numeric-sku")!.sku, "12345");
  assert.equal(rows.find((r) => r.slug === "excel-special-chars")!.name, 'Quote & <Special> "chars"');
  assert.equal((await t.db.productImport.findFirstOrThrow()).format, "xlsx");

  const built = xlsx([HEAD, ["Built Sheet Product", "built-sheet-product", "test-publisher", "test-category"]]);
  assert.equal((await post(xlsxBody("commit", built))).status, 201);
  assert.equal(await t.db.productVariant.count(), 6);
});

test("a missing or ambiguous mapping is refused before anything is read, naming the problem", async () => {
  const text = csv(["name", "slug", "publisher", "category", "product"], [["A", "a-a", "test-publisher", "test-category", "x"]]);
  const missing = await post(csvBody("preview", text, { mapping: { name: "name", publisher: "publisher", category: "category" } }));
  assert.equal(missing.status, 400);
  assert.deepEqual((await json(missing)).error.details, [`The required field "Slug" is not mapped to a column.`]);
  const twice = await post(csvBody("preview", text, { mapping: { ...MAP, sku: "name" } }));
  assert.equal(twice.status, 400);
  assert.match((await json(twice)).error.details.join(), /mapped to both/);
  const nocol = await post(csvBody("commit", text, { mapping: { ...MAP, region: "nope" } }));
  assert.equal(nocol.status, 400);
  const dupHeaders = await post(csvBody("preview", csv(["name", "Name", "slug", "publisher", "category"], [["A", "B", "a-a", "p", "c"]])));
  assert.equal(dupHeaders.status, 400);
  assert.match((await json(dupHeaders)).error.details.join(), /same name/);
  assert.equal((await post(csvBody("commit", text, { mapping: undefined }))).status, 400);
  assert.deepEqual(await counts(), NONE);
});

test("unreadable files answer 400 with a message: empty, header only, binary text, legacy xls, not a workbook, garbage base64, wrong format for the field", async () => {
  for (const [body, pattern] of [
    [{ mode: "inspect", format: "csv", content: "   " }, /content is required/],
    [{ mode: "inspect", format: "csv", content: HEAD.join(",") }, /no products/],
    [{ mode: "inspect", format: "csv", content: "PK\u0003\u0004rest" }, /XLSX/],
    [{ mode: "inspect", format: "xlsx", contentBase64: Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), Buffer.alloc(64)]).toString("base64") }, /old binary/],
    [{ mode: "inspect", format: "xlsx", contentBase64: Buffer.from("name,slug\n1,2\n").toString("base64") }, /not an \.xlsx/],
    [{ mode: "inspect", format: "xlsx", contentBase64: "%%%not-base64%%%" }, /base64/],
    [{ mode: "inspect", format: "csv", contentBase64: "AAAA" }, /only for xlsx/],
    [{ mode: "inspect", format: "xlsx", content: "a" }, /contentBase64 is required|only for csv/],
    [{ mode: "wipe", format: "csv", content: "a,b\n1,2" }, /mode must be/],
    [{ mode: "inspect", format: "csv", content: "a,b\n1,2", extra: true }, /extra/],
  ] as const) {
    const res = await post(body);
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 80));
    assert.match(JSON.stringify(await json(res)), pattern);
  }
  const truncated = xlsx([HEAD, ["A", "a-a", "p", "c"]]).subarray(0, 150);
  const res = await post({ mode: "inspect", format: "xlsx", contentBase64: truncated.toString("base64") });
  assert.equal(res.status, 400);
  assert.deepEqual(await counts(), NONE);
});

test("bad rows are reported exactly and a commit refuses to drop them silently; with explicit acknowledgement only the valid rows import, and the rejection is recorded", async () => {
  const text = csv(HEAD, [
    ["Good One", "good-one", "test-publisher", "test-category"],
    ["Good Two", "good-two", "test-publisher", "test-category"],
    ["Bad Slug", "Bad Slug!", "test-publisher", "test-category"],
    ["Unknown Publisher", "unknown-publisher", "no-such-publisher", "test-category"],
    ["Unknown Category", "unknown-category", "test-publisher", "no-such-category"],
    ["", "no-name", "test-publisher", "test-category"],
  ]);
  const preview = (await json(await post(csvBody("preview", text)))).data;
  assert.deepEqual(preview.counts, { rows: 6, ready: 2, invalid: 4, duplicateInFile: 0, alreadyExists: 0, priced: 0 });
  assert.deepEqual(preview.problems.map((p: { line: number }) => p.line), [4, 5, 6, 7]);
  assert.match(preview.problems[1].errors.join(), /There is no publisher "no-such-publisher"/);
  assert.match(preview.problems[2].errors.join(), /There is no category "no-such-category"/);

  const refused = await post(csvBody("commit", text));
  assert.equal(refused.status, 409);
  assert.deepEqual(await counts(), NONE, "refusal stores nothing");

  const ok = await post(csvBody("commit", text, { acceptSkipped: true }));
  assert.equal(ok.status, 201);
  const out = (await json(ok)).data;
  assert.deepEqual([out.rowCount, out.created, out.rejected], [6, 2, 4]);
  assert.deepEqual((await t.db.productVariant.findMany({ orderBy: { slug: "asc" } })).map((x) => x.slug), ["good-one", "good-two"]);
  const imp = await t.db.productImport.findUniqueOrThrow({ where: { id: out.importId } });
  assert.deepEqual([imp.rowCount, imp.createdCount, imp.rejectedCount], [6, 2, 4]);
  assert.equal((await post(csvBody("commit", csv(HEAD, [["x", "BAD SLUG", "p", "c"]]), { acceptSkipped: true }))).status, 409); // nothing importable, even acknowledged
});

test("references: publisher and category match by slug or exact name (any case), a subcategory must belong to its category, an ambiguous name is refused", async () => {
  await t.db.publisher.create({ data: { slug: "twin-a", name: "Twin" } });
  await t.db.publisher.create({ data: { slug: "twin-b", name: "Twin" } });
  const text = csv([...HEAD, "subcategory"], [
    ["By Slug", "by-slug", "test-publisher", "test-category", "test-sub"],
    ["By Name", "by-name", "TEST PUBLISHER", "test category", "Test Sub"],
    ["Wrong Sub", "wrong-sub", "test-publisher", "other-category", "test-sub"],
    ["Ambiguous", "ambiguous", "Twin", "test-category", ""],
    ["Twin By Slug", "twin-by-slug", "twin-a", "test-category", ""],
  ]);
  const mapping = { ...MAP, subcategory: "subcategory" };
  const preview = (await json(await post(csvBody("preview", text, { mapping })))).data;
  assert.deepEqual([preview.counts.ready, preview.counts.invalid], [3, 2]);
  assert.match(preview.problems[0].errors.join(), /There is no subcategory of that category "test-sub"/);
  assert.match(preview.problems[1].errors.join(), /Several publishers are called "Twin": use the slug/);
  await post(csvBody("commit", text, { mapping, acceptSkipped: true }));
  const sub = await t.db.productVariant.findUniqueOrThrow({ where: { slug: "by-name" }, include: { family: true } });
  assert.equal(sub.family.subcategoryId, subId);
});

test("duplicates inside the file (slug, SKU) and against the catalogue (slug, former address, SKU in any case) are found; the first row wins", async () => {
  const existing = await createProduct(t.db, ACTOR, { name: "Existing", slug: "existing", publisherId: pubId, categoryId: catId, subcategoryId: null, variantLabel: null, shortDescription: null, description: null, platforms: [], licenceType: null, termMonths: null, region: null });
  await t.db.productVariant.update({ where: { id: existing.id }, data: { sku: "EXIST-SKU" } });
  await t.db.productSlugAlias.create({ data: { slug: "old-address", variantId: existing.id } });
  const text = csv([...HEAD, "sku"], [
    ["First", "dup-slug", "test-publisher", "test-category", "SKU-1"],
    ["Second Same Slug", "dup-slug", "test-publisher", "test-category", ""],
    ["Same Sku", "other-slug", "test-publisher", "test-category", "sku-1"],
    ["Existing Slug", "existing", "test-publisher", "test-category", ""],
    ["Former Address", "old-address", "test-publisher", "test-category", ""],
    ["Existing Sku", "new-slug", "test-publisher", "test-category", "exist-sku"],
    ["Clean", "clean", "test-publisher", "test-category", "SKU-9"],
  ]);
  const preview = (await json(await post(csvBody("preview", text, { mapping: { ...MAP, sku: "sku" } })))).data;
  assert.deepEqual(preview.counts, { rows: 7, ready: 2, invalid: 0, duplicateInFile: 2, alreadyExists: 3, priced: 0 });
  const why = Object.fromEntries(preview.problems.map((p: { line: number; outcome: string; errors: string[] }) => [p.line, [p.outcome, p.errors[0]]]));
  assert.deepEqual(why[3], ["duplicate_in_file", `The slug "dup-slug" already appears on line 2.`]);
  assert.deepEqual(why[4], ["duplicate_in_file", `The SKU "sku-1" already appears on line 2.`]);
  assert.match(why[5][1], /already uses the slug "existing"/);
  assert.match(why[6][1], /former address of one\) already uses the slug "old-address"/);
  assert.match(why[7][1], /already uses the SKU "exist-sku"/);
  const ok = await post(csvBody("commit", text, { mapping: { ...MAP, sku: "sku" }, acceptSkipped: true }));
  assert.equal(ok.status, 201);
  assert.deepEqual((await t.db.productVariant.findMany({ where: { importId: { not: null } }, orderBy: { slug: "asc" } })).map((x) => x.slug), ["clean", "dup-slug"]);
});

test("the admin's New product now also refuses a slug that is another product's former address", async () => {
  const a = await createProduct(t.db, ACTOR, { name: "A", slug: "slug-a", publisherId: pubId, categoryId: catId, subcategoryId: null, variantLabel: null, shortDescription: null, description: null, platforms: [], licenceType: null, termMonths: null, region: null });
  await t.db.productSlugAlias.create({ data: { slug: "former", variantId: a.id } });
  await assert.rejects(createProduct(t.db, ACTOR, { name: "B", slug: "former", publisherId: pubId, categoryId: catId, subcategoryId: null, variantLabel: null, shortDescription: null, description: null, platforms: [], licenceType: null, termMonths: null, region: null }), /already in use/);
});

test("permissions: anonymous 401, customer 403; prices need pricing:write for the whole file; rollback needs catalogue:delete", async () => {
  const text = csv([...HEAD, "selling_price", "currency"], [["Priced", "priced", "test-publisher", "test-category", "10", "EUR"]]);
  const mapping = { ...MAP, sellingPrice: "selling_price", currency: "currency" };
  assert.equal((await post(csvBody("inspect", text), null)).status, 401);
  assert.equal((await post(csvBody("commit", text, { mapping }), null)).status, 401);
  assert.equal((await post(csvBody("inspect", text), customerSession("c1"))).status, 403);
  assert.equal((await post(csvBody("commit", text, { mapping }), customerSession("c1"))).status, 403);
  // an administrator without pricing:write may import products, but not a file that sets prices
  const refused = await post(csvBody("commit", text, { mapping }), restrictedAdmin);
  assert.equal(refused.status, 403);
  assert.equal((await post(csvBody("preview", text, { mapping }), restrictedAdmin)).status, 403);
  assert.deepEqual(await counts(), NONE);
  const noPrice = await post(csvBody("commit", csv(HEAD, [["Plain", "plain", "test-publisher", "test-category"]])), restrictedAdmin);
  assert.equal(noPrice.status, 201);
  const importId = (await json(noPrice)).data.importId;
  const rollback = (s: Sess) => api(s).productImportRollbackPost(new Request(`${SITE}/api/admin/product-imports/${importId}/rollback`, { method: "POST", headers: { "content-type": "application/json", origin: SITE }, body: JSON.stringify({ confirm: true, reason: "test rollback" }) }), { params: Promise.resolve({ id: importId }) });
  assert.equal((await rollback(null)).status, 401);
  assert.equal((await rollback(customerSession("c1"))).status, 403);
  assert.equal((await rollback(restrictedAdmin)).status, 403);
  assert.equal(await t.db.productVariant.count(), 1);
  // history reads follow catalogue:read
  const list = (s: Sess) => api(s).productImports(new Request(`${SITE}/api/admin/product-imports`));
  assert.equal((await list(null)).status, 401);
  assert.equal((await list(customerSession("c1"))).status, 403);
  assert.equal((await list(restrictedAdmin)).status, 200);
});

test("CSRF and request shape: a wrong Origin or a non-JSON body is refused before the file is read", async () => {
  const body = JSON.stringify(csvBody("commit", csv(HEAD, [["A", "a-a", "test-publisher", "test-category"]])));
  const wrongOrigin = await api().productImportPost(new Request(`${SITE}/api/admin/product-imports`, { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.example" }, body }));
  assert.ok([403, 400].includes(wrongOrigin.status));
  const form = await api().productImportPost(new Request(`${SITE}/api/admin/product-imports`, { method: "POST", headers: { "content-type": "text/plain", origin: SITE }, body }));
  assert.ok([400, 415].includes(form.status));
  assert.deepEqual(await counts(), NONE);
});

test("a database failure part-way through rolls the whole import back: no products, families, prices, history or audit", async () => {
  await t.sql(`CREATE FUNCTION fail_on_boom() RETURNS trigger AS $$ BEGIN IF NEW.slug = 'boom-product' THEN RAISE EXCEPTION 'injected failure'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql`);
  await t.sql(`CREATE TRIGGER fail_on_boom BEFORE INSERT ON "ProductVariant" FOR EACH ROW EXECUTE FUNCTION fail_on_boom()`);
  try {
    const text = csv([...HEAD, "selling_price", "currency"], [...products(20, "ok").map((r) => [...r, "5", "EUR"]), ["Boom", "boom-product", "test-publisher", "test-category", "5", "EUR"], ...products(5, "after").map((r) => [...r, "5", "EUR"])]);
    const res = await post(csvBody("commit", text, { mapping: { ...MAP, sellingPrice: "selling_price", currency: "currency" } }));
    assert.equal(res.status, 500);
    assert.equal((await res.text()).includes("injected failure"), false, "no database message reaches the client");
    assert.deepEqual(await counts(), NONE);
    assert.equal(await t.db.adminAuditLog.count(), 0);
  } finally {
    await t.sql(`DROP TRIGGER fail_on_boom ON "ProductVariant"; DROP FUNCTION fail_on_boom()`);
  }
  assert.equal((await post(csvBody("commit", csv(HEAD, products(3, "retry"))))).status, 201, "the same kind of import works once the fault is gone");
});

test("two simultaneous imports of the same file create each product once; the loser fails cleanly with nothing half-written", async () => {
  const text = csv(HEAD, products(150, "race"));
  const [a, b] = await Promise.all([post(csvBody("commit", text)), post(csvBody("commit", text))]);
  assert.deepEqual([a.status, b.status].sort(), [201, 409]);
  assert.deepEqual(await counts(), { variants: 150, families: 150, imports: 1, prices: 0 });
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "product.import" } }), 1);
  // overlapping but different files: whoever commits second loses only if they collide, and then loses everything
  const other = csv(HEAD, [...products(10, "mixed"), ...products(1, "race")]);
  const res = await post(csvBody("commit", other));
  assert.equal(res.status, 409, "a row clashing with the catalogue needs acknowledgement");
});

test("SCALE: 300 products from a CSV and 250 from an XLSX import with prices, references and duplicates; history, listing and counts agree", async () => {
  const head = [...HEAD, "sku", "selling_price", "list_price", "currency", "licence_type", "region", "platforms", "short_description"];
  const rows = Array.from({ length: 300 }, (_, i) => [`Scale CSV ${i}`, `scale-csv-${i}`, i % 2 ? "test-publisher" : "Test Publisher", i % 3 ? "test-category" : "other-category", `SCALE-C-${i}`, (10 + (i % 90)).toFixed(2), (100 + (i % 90)).toFixed(2), "EUR", ["perpetual", "subscription", "second_hand"][i % 3], ["EU", "UK", "US", "WW"][i % 4], "Windows;macOS", `Synthetic product ${i}`]);
  rows.push(["Scale CSV 0 again", "scale-csv-0", "test-publisher", "test-category", "", "", "", "", "", "", "", ""]);
  rows.push(["Bad ref", "scale-bad-ref", "ghost-publisher", "test-category", "", "", "", "", "", "", "", ""]);
  const mapping = { ...MAP, sku: "sku", sellingPrice: "selling_price", listPrice: "list_price", currency: "currency", licenceType: "licence_type", region: "region", platforms: "platforms", shortDescription: "short_description" };
  const text = csv(head, rows);
  const t0 = Date.now();
  const preview = (await json(await post(csvBody("preview", text, { mapping })))).data;
  assert.deepEqual(preview.counts, { rows: 302, ready: 300, invalid: 1, duplicateInFile: 1, alreadyExists: 0, priced: 300 });
  assert.equal((await post(csvBody("commit", text, { mapping }))).status, 409);
  const res = await post(csvBody("commit", text, { mapping, acceptSkipped: true, sourceName: "scale.csv" }));
  assert.equal(res.status, 201);
  const out = (await json(res)).data;
  assert.deepEqual([out.rowCount, out.created, out.rejected], [302, 300, 2]);
  assert.ok(Date.now() - t0 < 60_000, `300 products took ${Date.now() - t0} ms`);
  assert.deepEqual(await counts(), { variants: 300, families: 300, imports: 1, prices: 300 });
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "product.create" } }), 300);

  // an XLSX of 250 more, through the same path
  const sheet = [HEAD, ...Array.from({ length: 250 }, (_, i) => [`Scale XLSX ${i}`, `scale-xlsx-${i}`, "test-publisher", "test-category"])];
  const xr = await post(xlsxBody("commit", xlsx(sheet, { sheetName: "Catalogue" })));
  assert.equal(xr.status, 201);
  assert.equal(await t.db.productVariant.count(), 550);

  // history and listing agree with the database
  const hist = await json(await api().productImports(new Request(`${SITE}/api/admin/product-imports`)));
  assert.deepEqual(hist.data.map((h: { format: string; createdCount: number; rowCount: number }) => [h.format, h.createdCount, h.rowCount]).sort(), [["csv", 300, 302], ["xlsx", 250, 250]]);
  const detail = (await json(await api().productImportGet(new Request(`${SITE}/api/admin/product-imports/${out.importId}`), { params: Promise.resolve({ id: out.importId }) }))).data.import;
  assert.deepEqual([detail.productCount, detail.products.length, detail.status, detail.sourceName], [300, 100, "completed", "scale.csv"]);
  const listed = await json(await api().products(new Request(`${SITE}/api/admin/products?pageSize=100&origin=commercial&status=draft`)));
  assert.equal(listed.meta.total, 550, "imported products appear in the admin product list");
});

test("the 1,000-row limit is enforced; 1,001 rows are refused without reading further", async () => {
  assert.equal((await post(csvBody("preview", csv(HEAD, products(1001, "limit"))))).status, 400);
  const ok = await post(csvBody("commit", csv(HEAD, products(1000, "limit"))));
  assert.equal(ok.status, 201);
  assert.equal(await t.db.productVariant.count(), 1000);
});

test("imported products are drafts: invisible to the storefront until an administrator publishes them, then visible like any other", async () => {
  await post(csvBody("commit", csv(HEAD, [["Storefront Check", "storefront-check", "test-publisher", "test-category"]])));
  const repo = createStorefrontRepository(t.db);
  assert.equal(await repo.resolveSlug("storefront-check"), null);
  assert.equal((await repo.queryProducts({ sort: "featured", page: 1, q: "storefront check" })).items.length, 0);
  const v = await t.db.productVariant.findUniqueOrThrow({ where: { slug: "storefront-check" } });
  await updateProduct(t.db, ACTOR, v.id, { status: "active" }, { canApprove: true });
  const page = (await repo.resolveSlug("storefront-check"))!.product;
  assert.equal(page.name, "Storefront Check");
  assert.equal((await repo.queryProducts({ sort: "featured", page: 1, q: "storefront check" })).items.length, 1);
  await updateProduct(t.db, ACTOR, v.id, { status: "discontinued" }, { canApprove: true });
  assert.equal(await repo.resolveSlug("storefront-check"), null);
});

test("nothing from the file beyond the mapped fields is stored or returned: ignored columns, raw contents and the file itself never persist", async () => {
  const SECRET = "IGNORED-COLUMN-SENTINEL-4471";
  const text = csv([...HEAD, "internal_notes"], [["Leak Check", "leak-check", "test-publisher", "test-category", SECRET]]);
  const res = await post(csvBody("commit", text));
  const body = await res.text();
  assert.equal(res.status, 201);
  assert.equal(body.includes(SECRET) || body.includes("internal_notes"), false, "not in the response");
  const everywhere = JSON.stringify({
    variants: await t.db.productVariant.findMany(), imports: await t.db.productImport.findMany(), audit: await t.db.adminAuditLog.findMany(), families: await t.db.productFamily.findMany(),
  });
  assert.equal(everywhere.includes(SECRET), false, "not in any table the import writes");
  assert.equal(/password|token|ciphertext|fingerprint|keyCiphertext/i.test(JSON.stringify(await t.db.adminAuditLog.findMany())), false);
  const preview = await (await post(csvBody("preview", text))).text();
  assert.equal(preview.includes(SECRET), false);
  assert.match(preview, /internal_notes/, "the ignored column is named, so the administrator sees what was left out");
});

test("rolling back an untouched import deletes exactly its products, families and prices, records who and why, and refuses a second time", async () => {
  const keep = await createProduct(t.db, ACTOR, { name: "Keep", slug: "keep-me", publisherId: pubId, categoryId: catId, subcategoryId: null, variantLabel: null, shortDescription: null, description: null, platforms: [], licenceType: null, termMonths: null, region: null });
  const text = csv([...HEAD, "selling_price", "currency"], products(12, "undo").map((r) => [...r, "5", "EUR"]));
  const importId = (await json(await post(csvBody("commit", text, { mapping: { ...MAP, sellingPrice: "selling_price", currency: "currency" } })))).data.importId;
  assert.deepEqual(await counts(), { variants: 13, families: 13, imports: 1, prices: 12 });
  const rollback = (reason: unknown = "Wrong file uploaded") => api().productImportRollbackPost(new Request(`${SITE}/api/admin/product-imports/${importId}/rollback`, { method: "POST", headers: { "content-type": "application/json", origin: SITE }, body: JSON.stringify({ confirm: true, reason }) }), { params: Promise.resolve({ id: importId }) });
  assert.equal((await rollback("x")).status, 400, "a reason is required");
  const res = await rollback();
  assert.equal(res.status, 200);
  assert.deepEqual((await json(res)).data, { id: importId, status: "rolled_back", deleted: 12 });
  assert.deepEqual(await counts(), { variants: 1, families: 1, imports: 1, prices: 0 });
  assert.equal((await t.db.productVariant.findUniqueOrThrow({ where: { id: keep.id } })).slug, "keep-me", "an unrelated product is untouched");
  const imp = await t.db.productImport.findUniqueOrThrow({ where: { id: importId } });
  assert.deepEqual([imp.status, imp.rolledBackByEmail, imp.rollbackReason, imp.createdCount], ["rolled_back", "admin@example.test", "Wrong file uploaded", 12]);
  const audit = await t.db.adminAuditLog.findFirstOrThrow({ where: { action: "product.import.rollback" } });
  assert.deepEqual([audit.entityId, (audit.metadata as { deleted: number }).deleted], [importId, 12]);
  assert.equal((await rollback()).status, 409);
  assert.equal(await t.db.productImport.count({ where: { status: "rolled_back" } }), 1);
});

test("a rollback is refused, and deletes nothing, once any product has moved on: published, in a cart, holding a key, mapped to a supplier", async () => {
  const importId = (await json(await post(csvBody("commit", csv(HEAD, products(5, "keepers")))))).data.importId;
  const rollback = () => api().productImportRollbackPost(new Request(`${SITE}/api/admin/product-imports/${importId}/rollback`, { method: "POST", headers: { "content-type": "application/json", origin: SITE }, body: JSON.stringify({ confirm: true, reason: "try it" }) }), { params: Promise.resolve({ id: importId }) });
  const [first, second, third] = await t.db.productVariant.findMany({ where: { importId }, orderBy: { slug: "asc" } });

  await updateProduct(t.db, ACTOR, first.id, { status: "inactive" }, { canApprove: true });
  let res = await rollback();
  assert.equal(res.status, 409);
  assert.match(JSON.stringify(await json(res)), /1 product is no longer a draft/);
  await updateProduct(t.db, ACTOR, first.id, { status: "draft" }, { canApprove: true });

  const customer = await t.db.customer.create({ data: { email: "c@example.test", passwordHash: "x", name: "C" } });
  const cart = await t.db.cart.create({ data: { customerId: customer.id, currency: "EUR", status: "open", expiresAt: new Date(Date.now() + 86_400_000) } });
  await t.db.cartItem.create({ data: { cartId: cart.id, variantId: second.id, quantity: 1, unitPriceCents: 100, currency: "EUR", priceBasis: "licensehub", priceSnapshotAt: new Date() } });
  res = await rollback();
  assert.equal(res.status, 409);
  assert.match(JSON.stringify(await json(res)), /1 in a cart/);
  await t.db.cartItem.deleteMany();

  const supplier = await t.db.supplier.create({ data: { slug: "sup", name: "Sup", type: "distributor" } });
  await t.db.supplierProduct.create({ data: { supplierId: supplier.id, supplierSku: "S-1", variantId: third.id, mappingStatus: "mapped" } });
  res = await rollback();
  assert.equal(res.status, 409);
  assert.match(JSON.stringify(await json(res)), /1 mapped to a supplier/);

  assert.equal(await t.db.productVariant.count({ where: { importId } }), 5, "nothing was deleted");
  assert.equal((await t.db.productImport.findUniqueOrThrow({ where: { id: importId } })).status, "completed");
  await t.db.supplierProduct.deleteMany();
  assert.equal((await rollback()).status, 200, "once nothing depends on them, the rollback goes through");
});

test("history detail is 404 for unknown or malformed ids; ids from the URL are never trusted", async () => {
  const get = (id: string) => api().productImportGet(new Request(`${SITE}/api/admin/product-imports/${id}`), { params: Promise.resolve({ id }) });
  assert.equal((await get("clnotarealidxxxxxxxxxxxxx")).status, 404);
  assert.equal((await get("../../etc/passwd")).status, 404);
  assert.equal((await get("a b")).status, 404);
});

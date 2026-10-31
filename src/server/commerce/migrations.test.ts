// Applies the real migration files to an in-process PostgreSQL (PGlite, WASM) and checks the integrity
// rules the application relies on. The database is created fresh in memory for this file only: it is an
// isolated test database, nothing persists, and no external server is needed.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";

const MIGRATIONS = new URL("../../../prisma/migrations/", import.meta.url);
const db = new PGlite();

before(async () => {
  const dirs = readdirSync(MIGRATIONS, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  for (const d of dirs) await db.exec(readFileSync(new URL(`${d}/migration.sql`, MIGRATIONS), "utf8"));
});

after(async () => {
  await db.close();
});

const rejects = async (sql: string, pattern: RegExp) => assert.rejects(db.exec(sql), pattern);

async function seedBase() {
  await db.exec(`
    INSERT INTO "Publisher"(id, slug, name, "updatedAt") VALUES ('pub','pub','Pub', now());
    INSERT INTO "Category"(id, slug, name, "updatedAt") VALUES ('cat','cat','Cat', now());
    INSERT INTO "ProductFamily"(id, "catalogueFamilyId", "publisherId", "categoryId", "updatedAt") VALUES ('fam','fam','pub','cat', now());
    INSERT INTO "ProductVariant"(id, "catalogueProductId", "familyId", slug, name, "updatedAt") VALUES ('var','var','fam','var','Var', now());
    INSERT INTO "Customer"(id, email, "updatedAt") VALUES ('cus','a@b.cd', now());
  `);
}

test("all migrations apply to an empty database and create the commerce tables", async () => {
  const { rows } = await db.query<{ table_name: string }>(`SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY 1`);
  const names = rows.map((r) => r.table_name);
  for (const t of ["ProductFamily", "ProductVariant", "VariantPrice", "Customer", "Address", "Cart", "CartItem", "Order", "OrderItem", "Payment", "Supplier", "SupplierProduct", "SupplierCost", "LicenceInventory", "LicenceAssignment"]) assert.ok(names.includes(t), t);
  await seedBase();
});

test("a new product variant is reference-only by default: draft, no price, unknown availability, no stock, no SKU", async () => {
  const { rows } = await db.query<Record<string, unknown>>(`SELECT status, origin, availability, "stockQuantity", sku FROM "ProductVariant" WHERE id='var'`);
  assert.deepEqual(rows[0], { status: "draft", origin: "reference", availability: "unknown", stockQuantity: null, sku: null });
  assert.equal((await db.query(`SELECT 1 FROM "VariantPrice"`)).rows.length, 0);
  assert.equal((await db.query(`SELECT 1 FROM "LicenceInventory"`)).rows.length, 0); // the inventory starts empty
});

test("prices: a publisher price can never be the selling price, a basis needs a price, amounts are not negative", async () => {
  await rejects(`INSERT INTO "VariantPrice"(id,"variantId",currency,"sellingPriceCents","priceBasis","updatedAt") VALUES ('p1','var','EUR',100,'publisher_reference', now())`, /VariantPrice_no_publisher_selling_price/);
  await rejects(`INSERT INTO "VariantPrice"(id,"variantId",currency,"sellingPriceCents","updatedAt") VALUES ('p2','var','EUR',100, now())`, /VariantPrice_basis_matches_price/);
  await rejects(`INSERT INTO "VariantPrice"(id,"variantId",currency,"priceBasis","updatedAt") VALUES ('p3','var','EUR','licensehub', now())`, /VariantPrice_basis_matches_price/);
  await rejects(`INSERT INTO "VariantPrice"(id,"variantId",currency,"referencePriceCents","updatedAt") VALUES ('p4','var','EUR',-1, now())`, /VariantPrice_amounts_nonnegative/);
  await db.exec(`INSERT INTO "VariantPrice"(id,"variantId",currency,"referencePriceCents","updatedAt") VALUES ('p5','var','EUR',9900, now())`); // reference-only is fine
  await rejects(`INSERT INTO "VariantPrice"(id,"variantId",currency,"updatedAt") VALUES ('p6','var','EUR', now())`, /VariantPrice_variantId_currency_key/); // one row per currency
  await db.exec(`DELETE FROM "VariantPrice"`);
  await db.exec(`INSERT INTO "VariantPrice"(id,"variantId",currency,"sellingPriceCents","priceBasis","updatedAt") VALUES ('p7','var','EUR',100,'licensehub', now())`);
});

test("variants: SKU and slug are unique when present; many variants may have no SKU", async () => {
  await db.exec(`INSERT INTO "ProductVariant"(id,"catalogueProductId","familyId",slug,name,"updatedAt") VALUES ('var2','var2','fam','var2','V2', now())`); // second NULL sku
  await db.exec(`UPDATE "ProductVariant" SET sku='S-1' WHERE id='var'`);
  await rejects(`UPDATE "ProductVariant" SET sku='S-1' WHERE id='var2'`, /ProductVariant_sku_key/);
  await rejects(`INSERT INTO "ProductVariant"(id,"catalogueProductId","familyId",slug,name,"updatedAt") VALUES ('v3','v3','fam','var','dup', now())`, /ProductVariant_slug_key/);
});

test("carts: one line per variant, positive quantity, snapshot must be a LicenseHub price, one open cart per customer", async () => {
  await db.exec(`INSERT INTO "Cart"(id,"customerId",currency,"updatedAt") VALUES ('c1','cus','EUR', now())`);
  await db.exec(`INSERT INTO "CartItem"(id,"cartId","variantId",quantity,"unitPriceCents",currency,"priceBasis","updatedAt") VALUES ('i1','c1','var',1,100,'EUR','licensehub', now())`);
  await rejects(`INSERT INTO "CartItem"(id,"cartId","variantId",quantity,"unitPriceCents",currency,"priceBasis","updatedAt") VALUES ('i2','c1','var',1,100,'EUR','licensehub', now())`, /CartItem_cartId_variantId_key/);
  await rejects(`INSERT INTO "CartItem"(id,"cartId","variantId",quantity,"unitPriceCents",currency,"priceBasis","updatedAt") VALUES ('i3','c1','var2',0,100,'EUR','licensehub', now())`, /CartItem_quantity_positive/);
  await rejects(`INSERT INTO "CartItem"(id,"cartId","variantId",quantity,"unitPriceCents",currency,"priceBasis","updatedAt") VALUES ('i4','c1','var2',1,100,'EUR','publisher_reference', now())`, /CartItem_licensehub_priced/);
  await rejects(`INSERT INTO "Cart"(id,"customerId",currency,"updatedAt") VALUES ('c2','cus','EUR', now())`, /Cart_one_open_per_customer/);
  await db.exec(`UPDATE "Cart" SET status='converted' WHERE id='c1'`);
  await db.exec(`INSERT INTO "Cart"(id,"customerId",currency,"updatedAt") VALUES ('c2','cus','EUR', now())`);
});

const order = (id: string, sub: number, disc: number, tax: number, total: number) =>
  `INSERT INTO "Order"(id,"orderNumber","customerId",currency,"subtotalCents","discountCents","taxCents","totalCents","taxBasis","billingAddress","updatedAt") VALUES ('${id}','${id}','cus','EUR',${sub},${disc},${tax},${total},'rule:x','{}', now())`;

test("orders: totals must add up, and an order item survives deletion of the product it came from", async () => {
  await rejects(order("o1", 1000, 0, 250, 1000), /Order_total_adds_up/);
  await rejects(order("o2", -1, 0, 0, -1), /Order_amounts_nonnegative/);
  await db.exec(order("o3", 1000, 100, 225, 1125));
  await db.exec(`INSERT INTO "OrderItem"(id,"orderId","variantId","productName","publisherName","productSnapshot",quantity,"unitPriceCents","taxRateBps","taxCents","totalCents") VALUES ('oi1','o3','var2','Sold Name','Pub','{}',1,1000,2500,225,1125)`);
  await db.exec(`DELETE FROM "ProductVariant" WHERE id='var2'`);
  const { rows } = await db.query<Record<string, unknown>>(`SELECT "variantId", "productName", "unitPriceCents" FROM "OrderItem" WHERE id='oi1'`);
  assert.deepEqual(rows[0], { variantId: null, productName: "Sold Name", unitPriceCents: 1000 }); // history intact
  await rejects(`INSERT INTO "OrderItem"(id,"orderId","productName","publisherName","productSnapshot",quantity,"unitPriceCents","taxRateBps","taxCents","totalCents") VALUES ('oi2','o3','n','p','{}',0,1,0,0,1)`, /OrderItem_quantity_positive/);
});

test("payments: positive amount, idempotency key and provider reference are unique", async () => {
  await db.exec(`INSERT INTO "Payment"(id,"orderId",provider,"providerPaymentId","idempotencyKey","amountCents",currency,"updatedAt") VALUES ('pay1','o3','test','prov-1','idem-1',1125,'EUR', now())`);
  await rejects(`INSERT INTO "Payment"(id,"orderId",provider,"idempotencyKey","amountCents",currency,"updatedAt") VALUES ('pay2','o3','test','idem-1',1125,'EUR', now())`, /Payment_idempotencyKey_key/);
  await rejects(`INSERT INTO "Payment"(id,"orderId",provider,"providerPaymentId","idempotencyKey","amountCents",currency,"updatedAt") VALUES ('pay3','o3','test','prov-1','idem-3',1125,'EUR', now())`, /Payment_provider_providerPaymentId_key/);
  await rejects(`INSERT INTO "Payment"(id,"orderId",provider,"idempotencyKey","amountCents",currency,"updatedAt") VALUES ('pay4','o3','test','idem-4',0,'EUR', now())`, /Payment_amount_positive/);
  await db.exec(`INSERT INTO "PaymentWebhookEvent"(id,provider,"eventId") VALUES ('w1','test','evt-1')`);
  await rejects(`INSERT INTO "PaymentWebhookEvent"(id,provider,"eventId") VALUES ('w2','test','evt-1')`, /PaymentWebhookEvent_provider_eventId_key/); // a replayed event is a conflict
});

test("licences: the same key cannot be stocked twice, nor assigned to two order items", async () => {
  // Orders first: an assignment is only possible for a key held for that very line, of the same product (lifecycle triggers).
  await db.exec(order("o4", 200, 0, 0, 200));
  const line = (id: string) =>
    `INSERT INTO "OrderItem"(id,"orderId","variantId","productName","publisherName","productSnapshot",quantity,"unitPriceCents","taxRateBps","taxCents","totalCents") VALUES ('${id}','o4','var','n','p','{}',1,100,0,0,100)`;
  await db.exec(line("oi9"));
  await db.exec(line("oi3"));
  const inv = (id: string, fp: string) =>
    `INSERT INTO "LicenceInventory"(id,"variantId","keyCiphertext","keyFingerprint",status,"reservedUntil","reservedForOrderItemId","updatedAt") VALUES ('${id}','var','ct','${fp}','reserved', now() + interval '1 day','oi9', now())`;
  await db.exec(inv("lic1", "fp-1"));
  await rejects(inv("lic2", "fp-1"), /LicenceInventory_keyFingerprint_key/);
  await db.exec(`INSERT INTO "LicenceAssignment"(id,"orderItemId","inventoryId") VALUES ('as1','oi9','lic1')`);
  // the same line again: the unique index. Another line: the consistency trigger (the key is held for oi9 only).
  await rejects(`INSERT INTO "LicenceAssignment"(id,"orderItemId","inventoryId") VALUES ('as2','oi9','lic1')`, /LicenceAssignment_inventoryId_key/);
  await rejects(`INSERT INTO "LicenceAssignment"(id,"orderItemId","inventoryId") VALUES ('as3','oi3','lic1')`, /held for/);
  await rejects(`UPDATE "LicenceInventory" SET "acquisitionCostCents"=100 WHERE id='lic1'`, /LicenceInventory_cost_has_currency/);
});

test("suppliers: a supplier SKU is unique per supplier, and costs cannot be negative", async () => {
  await db.exec(`INSERT INTO "Supplier"(id,slug,name,type,"updatedAt") VALUES ('s1','s1','S1','distributor', now())`);
  await db.exec(`INSERT INTO "SupplierProduct"(id,"supplierId","supplierSku","updatedAt") VALUES ('sp1','s1','SKU-A', now())`);
  await rejects(`INSERT INTO "SupplierProduct"(id,"supplierId","supplierSku","updatedAt") VALUES ('sp2','s1','SKU-A', now())`, /SupplierProduct_supplierId_supplierSku_key/);
  await rejects(`INSERT INTO "SupplierCost"(id,"supplierProductId","costCents",currency) VALUES ('sc1','sp1',-5,'EUR')`, /SupplierCost_nonnegative/);
  assert.equal((await db.query<{ a: boolean }>(`SELECT "agreementConfirmed" AS a FROM "Supplier" WHERE id='s1'`)).rows[0].a, false); // no resale agreement by default
});

test("authentication tables: lower-case emails, one owner per session, unique token hashes, cascading cleanup, empty by default", async () => {
  const { rows } = await db.query<{ table_name: string }>(`SELECT table_name FROM information_schema.tables WHERE table_schema='public'`);
  for (const t of ["AdminUser", "AuthSession", "EmailVerificationToken", "PasswordResetToken"]) assert.ok(rows.some((r) => r.table_name === t), t);
  for (const t of ["AdminUser", "AuthSession", "EmailVerificationToken", "PasswordResetToken"]) assert.equal((await db.query(`SELECT 1 FROM "${t}"`)).rows.length, 0, `${t} starts empty`);
  await rejects(`INSERT INTO "Customer"(id,email,"updatedAt") VALUES ('mixed','Mixed@Case.test', now())`, /Customer_email_lowercase/);
  await rejects(`INSERT INTO "AdminUser"(id,email,name,"passwordHash",role,"updatedAt") VALUES ('a0','Boss@X.test','n','h','admin', now())`, /AdminUser_email_lowercase/);
  await rejects(`INSERT INTO "AdminUser"(id,email,name,"passwordHash",role,"updatedAt") VALUES ('a0','boss@x.test','n','h','root', now())`, /invalid input value for enum/);
  await db.exec(`INSERT INTO "AdminUser"(id,email,name,"passwordHash",role,"updatedAt") VALUES ('a1','boss@x.test','n','h','super_admin', now())`);
  await rejects(`INSERT INTO "AdminUser"(id,email,name,"passwordHash",role,"updatedAt") VALUES ('a2','boss@x.test','n','h','admin', now())`, /AdminUser_email_key/);
  const session = (id: string, customer: string | null, admin: string | null, expires = "now() + interval '1 day'") =>
    `INSERT INTO "AuthSession"(id,"tokenHash","customerId","adminId","expiresAt") VALUES ('${id}','hash-${id}',${customer ? `'${customer}'` : "NULL"},${admin ? `'${admin}'` : "NULL"},${expires})`;
  await db.exec(session("s1", "cus", null));
  await db.exec(session("s2", null, "a1"));
  await rejects(session("s3", "cus", "a1"), /AuthSession_exactly_one_owner/);
  await rejects(session("s4", null, null), /AuthSession_exactly_one_owner/);
  await rejects(session("s5", "cus", null, "now() - interval '1 day'"), /AuthSession_expiry_after_creation/);
  await rejects(`INSERT INTO "AuthSession"(id,"tokenHash","customerId","expiresAt") VALUES ('s6','hash-s1','cus', now() + interval '1 day')`, /AuthSession_tokenHash_key/);
  await rejects(session("s7", "ghost", null), /AuthSession_customerId_fkey/);
  await db.exec(`INSERT INTO "EmailVerificationToken"(id,"customerId","tokenHash","expiresAt") VALUES ('e1','cus','th-1', now() + interval '1 day')`);
  await rejects(`INSERT INTO "EmailVerificationToken"(id,"customerId","tokenHash","expiresAt") VALUES ('e2','cus','th-1', now() + interval '1 day')`, /EmailVerificationToken_tokenHash_key/);
  await db.exec(`INSERT INTO "PasswordResetToken"(id,"customerId","tokenHash","expiresAt") VALUES ('r1','cus','th-1', now() + interval '1 hour')`); // a separate table, a separate namespace
  await rejects(`INSERT INTO "PasswordResetToken"(id,"customerId","tokenHash","expiresAt") VALUES ('r2','cus','th-1', now() + interval '1 hour')`, /PasswordResetToken_tokenHash_key/);
  // removing an administrator removes their sessions; the customer used by the other tests is left alone
  await db.exec(`DELETE FROM "AdminUser" WHERE id='a1'`);
  assert.equal((await db.query(`SELECT 1 FROM "AuthSession" WHERE id='s2'`)).rows.length, 0);
  assert.equal((await db.query(`SELECT 1 FROM "AuthSession" WHERE id='s1'`)).rows.length, 1);
});

test("the authentication migration is additive: it creates objects, drops nothing, and its only data change is lower-casing emails", () => {
  const sql = readFileSync(new URL("20261027000000_auth_foundation/migration.sql", MIGRATIONS), "utf8").replace(/^--.*$/gm, "");
  assert.equal(/\b(DROP|TRUNCATE|DELETE\s+FROM|ALTER\s+TABLE\s+"[A-Za-z]+"\s+(DROP|ALTER\s+COLUMN|RENAME))/i.test(sql), false);
  assert.deepEqual(sql.match(/^UPDATE\s+"[A-Za-z]+"\s+SET\s+"[a-zA-Z]+"/gm), ['UPDATE "Customer" SET "email"']);
  assert.ok(/ALTER TABLE "Customer" ADD COLUMN\s+"passwordChangedAt"/.test(sql));
});

test("the commerce-slice migration is additive; LicenceAccessLog and RateLimitBucket enforce their rules", async () => {
  const sql = readFileSync(new URL("20261031000000_commerce_slice/migration.sql", MIGRATIONS), "utf8").replace(/^--.*$/gm, "");
  assert.equal(/\b(DROP|TRUNCATE|DELETE\s+FROM|UPDATE\s+"|ALTER\s+TABLE\s+"[A-Za-z]+"\s+(DROP|ALTER\s+COLUMN|RENAME))/i.test(sql), false, "no destructive or data-changing statement");
  for (const t of ["LicenceAccessLog", "RateLimitBucket"]) assert.equal((await db.query(`SELECT 1 FROM "${t}"`)).rows.length, 0, `${t} starts empty`);

  await db.exec(`INSERT INTO "Customer"(id, email, "updatedAt") VALUES ('slice-cus','slice@b.cd', now())`);
  const log = (id: string, action: string, customer = "slice-cus") => `INSERT INTO "LicenceAccessLog"(id,"customerId","orderId","assignmentId",action) VALUES ('${id}','${customer}','o','a','${action}')`;
  await db.exec(log("l1", "reveal"));
  await db.exec(log("l2", "reveal_denied"));
  await rejects(log("l3", "download"), /LicenceAccessLog_action_check/);
  await rejects(log("l4", "reveal", "ghost"), /LicenceAccessLog_customerId_fkey/);
  // the order and assignment ids are copies, not foreign keys: they may name something that no longer (or never) existed
  assert.equal((await db.query(`SELECT 1 FROM "LicenceAccessLog" WHERE "orderId"='o'`)).rows.length, 2);

  await db.exec(`INSERT INTO "RateLimitBucket"("key","windowStart","count") VALUES ('k', '2030-01-01T00:00:00Z', 1)`);
  await rejects(`INSERT INTO "RateLimitBucket"("key","windowStart","count") VALUES ('k', '2030-01-01T00:00:00Z', 1)`, /RateLimitBucket_pkey/);
  await rejects(`INSERT INTO "RateLimitBucket"("key","windowStart","count") VALUES ('k2', '2030-01-01T00:00:00Z', 0)`, /RateLimitBucket_count_check/);
  await db.exec(`INSERT INTO "RateLimitBucket"("key","windowStart","count") VALUES ('k', '2030-01-01T00:15:00Z', 1)`); // another window of the same caller is fine
});

// Development fixtures: just enough synthetic data to walk the whole purchase journey on a fresh local database.
//
//   npm run db:fixtures
//
// It is NOT part of the public seed (npm run db:seed) and is never run by a deploy. It creates, idempotently:
//   - an administrator (super_admin) and a customer whose email is already verified, both with a fixed DEVELOPMENT password
//   - one sellable product ("Fixture Office Suite") with a price, an authorised supplier mapping and synthetic licence keys
//   - the local settings the purchase journey needs, appended to .env.local ONLY where they are missing: the fake payment
//     provider, a freshly generated ENCRYPTION_KEY, and a fake tax rule for the made-up country "XX"
//
// Everything is synthetic and says so: "FIXTURE" in every name, slug and key; no real licence key, no real money, no real
// tax rate. Because it writes known passwords it refuses to run when NODE_ENV=production or when DATABASE_URL does not
// point at this machine (pass --allow-remote to override the second check for a throw-away staging database).
// Re-running is safe: existing rows are left as they are and missing ones are added.

import { config } from "dotenv";

config({ path: ".env.local", quiet: true });
config({ quiet: true });
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const FIXTURE_ADMIN = { email: "fixture-admin@example.test", name: "Fixture Admin", password: "fixture-admin-dev-password" };
export const FIXTURE_CUSTOMER = { email: "fixture-customer@example.test", name: "Fixture Customer", password: "fixture-customer-dev-password" };
const PRODUCT = { catalogueProductId: "fixture-office-suite", slug: "fixture-office-suite", name: "Fixture Office Suite (development only)", priceCents: 4900, keys: 10 };
const TAX_RULES = [
  { id: "fixture-xx-standard", country: "XX", taxClass: "standard", rateBps: 2000 },
  { id: "fixture-xx-zero", country: "XX", taxClass: "zero", rateBps: 0 },
];

function fail(message: string): never {
  console.error(`db:fixtures: ${message}`);
  process.exit(1);
}

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) fail("DATABASE_URL is not set (start a local database with: npm run db:dev)");
if (process.env.NODE_ENV === "production") fail("refusing to write known passwords with NODE_ENV=production");
let host = "";
try {
  host = new URL(databaseUrl).hostname;
} catch {
  fail("DATABASE_URL is not a valid URL");
}
const { fixturesTargetProblem } = await import("../src/server/demo/demoSafety.ts");
const nameProblem = fixturesTargetProblem(decodeURIComponent(new URL(databaseUrl).pathname.replace(/^\//, "")));
if (nameProblem) fail(nameProblem);
const local = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(host);
if (!local && !process.argv.includes("--allow-remote")) fail(`DATABASE_URL points at ${host}, not this machine; nothing was written (--allow-remote overrides, for a throw-away database only)`);

// ---------- local settings (.env.local; existing values are never touched) ----------

const envFile = join(process.cwd(), ".env.local");
const existing = existsSync(envFile) ? readFileSync(envFile, "utf8") : "";
const has = (name: string) => new RegExp(`^${name}=.+`, "m").test(existing) || Boolean(process.env[name]);
const wanted: Array<[string, string]> = [
  ["COMMERCE_ENABLED", "true"],
  ["PAYMENT_PROVIDER", "fake"],
  ["PAYMENT_SECRET_KEY", "fixture-payment-secret"],
  ["PAYMENT_WEBHOOK_SECRET", "fixture-webhook-secret"],
  ["ENCRYPTION_KEY", randomBytes(32).toString("base64")],
  ["TAX_RULES_JSON", JSON.stringify(TAX_RULES)],
];
const added = wanted.filter(([name]) => !has(name));
if (added.length) {
  appendFileSync(envFile, `${existing && !existing.endsWith("\n") ? "\n" : ""}# Added by npm run db:fixtures (development only)\n${added.map(([k, v]) => `${k}=${v}`).join("\n")}\n`);
  for (const [k, v] of added) process.env[k] ??= v;
}
const keyB64 = process.env.ENCRYPTION_KEY ?? "";
const encryptionKey = Buffer.from(keyB64, "base64");
if (encryptionKey.length !== 32) fail("ENCRYPTION_KEY must be 32 bytes, base64-encoded");

// ---------- data ----------

const { getDb } = await import("../src/server/db/prisma.ts");
const { createAdminAccount } = await import("../src/server/auth/admin.ts");
const { hashNewPassword } = await import("../src/server/auth/password.ts");
const { stockLicenceKey } = await import("../src/server/repositories/licences.ts");
const { LicenceError } = await import("../src/server/commerce/licence.ts");
const { checkKeyShape } = await import("../src/server/admin/licenceImport.ts");

const db = getDb();
const now = new Date();
const report: string[] = [];

try {
  // administrator
  const admin = await createAdminAccount({ db, now }, { ...FIXTURE_ADMIN, role: "super_admin" });
  if (admin.ok) report.push(`administrator created: ${FIXTURE_ADMIN.email}`);
  else if ("duplicate" in admin) report.push(`administrator already exists: ${FIXTURE_ADMIN.email}`);
  else fail(`administrator not created: ${admin.errors.join("; ")}`);

  // verified customer
  const customer = await db.customer.findUnique({ where: { email: FIXTURE_CUSTOMER.email }, select: { id: true } });
  if (customer) report.push(`customer already exists: ${FIXTURE_CUSTOMER.email}`);
  else {
    await db.customer.create({
      data: { email: FIXTURE_CUSTOMER.email, name: FIXTURE_CUSTOMER.name, passwordHash: await hashNewPassword(FIXTURE_CUSTOMER.password), passwordChangedAt: now, emailVerifiedAt: now, countryCode: "XX" },
      select: { id: true },
    });
    report.push(`verified customer created: ${FIXTURE_CUSTOMER.email}`);
  }

  // sellable product
  const publisher = await db.publisher.upsert({ where: { slug: "fixture-publisher" }, create: { slug: "fixture-publisher", name: "Fixture Publisher" }, update: {} });
  const category = await db.category.upsert({ where: { slug: "fixture-category" }, create: { slug: "fixture-category", name: "Fixture Category" }, update: {} });
  const family = await db.productFamily.upsert({
    where: { catalogueFamilyId: "fixture-family-office-suite" },
    create: { catalogueFamilyId: "fixture-family-office-suite", publisherId: publisher.id, categoryId: category.id },
    update: {},
  });
  let variant = await db.productVariant.findUnique({ where: { catalogueProductId: PRODUCT.catalogueProductId }, select: { id: true } });
  if (!variant) {
    variant = await db.productVariant.create({
      data: {
        catalogueProductId: PRODUCT.catalogueProductId,
        familyId: family.id,
        slug: PRODUCT.slug,
        sku: "FIXTURE-OFFICE-1",
        name: PRODUCT.name,
        variantLabel: "1 device",
        platforms: ["Windows"],
        licenceType: "perpetual",
        devices: 1,
        users: 1,
        region: "EU",
        taxClass: "standard",
        status: "active",
        origin: "commercial",
        availability: "in_stock",
        sourceName: "DEV FIXTURE ONLY",
      },
      select: { id: true },
    });
    await db.variantPrice.create({ data: { variantId: variant.id, currency: "EUR", sellingPriceCents: PRODUCT.priceCents, priceBasis: "licensehub" } });
    report.push(`sellable product created: ${PRODUCT.slug} (EUR ${(PRODUCT.priceCents / 100).toFixed(2)})`);
  } else report.push(`product already exists: ${PRODUCT.slug}`);

  const supplier = await db.supplier.upsert({
    where: { slug: "fixture-supplier" },
    create: { slug: "fixture-supplier", name: "Fixture Supplier (development only)", type: "distributor", agreementConfirmed: true },
    update: {},
  });
  const mapping = await db.supplierProduct.findFirst({ where: { supplierId: supplier.id, variantId: variant.id }, select: { id: true } });
  const supplierProductId =
    mapping?.id ?? (await db.supplierProduct.create({ data: { supplierId: supplier.id, supplierSku: "FIXTURE-SUP-OFFICE", variantId: variant.id, mappingStatus: "mapped" }, select: { id: true } })).id;

  // synthetic licence keys (deterministic, so a re-run adds none that exist)
  let stocked = 0;
  for (let i = 1; i <= PRODUCT.keys; i++) {
    const key = `FIXTURE-DEV0-ONLY-${String(i).padStart(4, "0")}`;
    const problem = checkKeyShape(key);
    if (problem) fail(`synthetic key rejected by the import rules: ${problem}`);
    try {
      await stockLicenceKey(db, { variantId: variant.id, supplierId: supplier.id, supplierProductId, plaintextKey: key, acquisitionCostCents: 1000, currency: "EUR" }, encryptionKey);
      stocked++;
    } catch (e) {
      if (!(e instanceof LicenceError && e.code === "duplicate_key")) throw e;
    }
  }
  report.push(`synthetic licence keys added: ${stocked}`);
} finally {
  await db.$disconnect();
}

console.log(report.map((l) => `  ${l}`).join("\n"));
if (added.length) console.log(`\n  local settings appended to .env.local: ${added.map(([k]) => k).join(", ")}\n  RESTART the dev server so it picks them up.`);
console.log(`
  Administrator  ${FIXTURE_ADMIN.email} / ${FIXTURE_ADMIN.password}   (http://localhost:3000/admin)
  Customer       ${FIXTURE_CUSTOMER.email} / ${FIXTURE_CUSTOMER.password}
  Product        /products/${PRODUCT.slug}   Payments use the fake provider: no money moves. Tax is a fake rule for country "XX".
`);

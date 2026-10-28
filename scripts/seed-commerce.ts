// Seeds PostgreSQL from the approved catalogue JSON (the seed/import source) as REFERENCE-ONLY records. The storefront
// then reads PostgreSQL, not the JSON:
// origin "reference", status "inactive", availability "unknown", no prices, no stock, no SKUs, no suppliers,
// no licence inventory. It does not pretend the reference products are LicenseHub inventory.
//
//   npm run db:seed                 write to the database named by DATABASE_URL
//   npm run db:seed -- --dry-run    print what would be written; needs no database
//   npm run db:seed -- --refresh    also re-copy descriptive fields of products that are still reference-origin
//
// Re-running is safe: rows are matched by their stable catalogue ids. An existing row's commercial fields
// (status, origin, availability, stock, SKU, slug, tax class, prices) are never touched, and its descriptive fields are
// only filled when empty (or re-copied with --refresh, for reference-origin rows only). See catalogueSeed.ts.

import { config } from "dotenv";
import { join } from "node:path";

config({ path: ".env.local", quiet: true }); // DATABASE_URL from `npm run db:dev`; values already in the environment win
config({ quiet: true });
import { loadApprovedCatalogue } from "../src/lib/catalogue/approved.ts";
import { planCatalogueSync } from "../src/server/commerce/catalogueSync.ts";

const dryRun = process.argv.includes("--dry-run");
const dir = process.env.CATALOGUE_APPROVED_DIR ?? join(process.cwd(), "data", "catalogue", "approved");
const data = loadApprovedCatalogue(dir);
if (!data) {
  console.error(`No approved catalogue in ${dir}. Run "npm run catalogue:reference" first.`);
  process.exit(1);
}
const plan = planCatalogueSync(data);
console.log(`Plan: ${plan.publishers.length} publishers, ${plan.categories.length} categories, ${plan.families.length} families, ${plan.variants.length} variants (all reference / inactive / unpriced)`);
if (dryRun) process.exit(0);

if (process.env.NODE_ENV === "production" && !process.argv.includes("--allow-production")) {
  console.error("Refusing to seed in production without --allow-production.");
  process.exit(1);
}

const { getDb } = await import("../src/server/db/prisma.ts");
const { seedReferenceCatalogue } = await import("../src/server/repositories/catalogueSeed.ts");
const db = getDb();
try {
  const stats = await seedReferenceCatalogue(db, plan, { refresh: process.argv.includes("--refresh") });
  console.log(`Seeded: ${stats.variantsCreated} created, ${stats.variantsFilled} completed, ${stats.relationsCreated} relations added.`);
} finally {
  await db.$disconnect();
}

// Imports the Tresbizz product catalogue from the client's PDF price list (data/catalogue/tresbizz/pdf-catalogue.json).
//
//   npm run db:seed-tresbizz -- --dry-run                       print what would be written; needs no database
//   npm run db:seed-tresbizz                                     create missing products and prices (existing ones are left as admins set them)
//   npm run db:seed-tresbizz -- --refresh-prices                 re-apply the document's prices and availability to existing products
//   npm run db:seed-tresbizz -- --confirm-resale-agreement       ALSO mark the Tresbizz supplier agreement as confirmed (only if it is on file)

import { config } from "dotenv";

config({ path: ".env.local", quiet: true });
config({ quiet: true });
import { loadTresbizzCatalogue, seedTresbizzCatalogue } from "../src/server/repositories/tresbizzCatalogue.ts";

const doc = loadTresbizzCatalogue();
const priced = doc.products.filter((p) => Object.keys(p.prices).length);
console.log(`Source: ${doc.source}`);
console.log(`Plan: ${doc.products.length} products (${priced.length} priced in AED + USD, ${doc.products.length - priced.length} out of stock / unpriced), ${doc.publishers.length} publishers`);
if (process.argv.includes("--dry-run")) {
  for (const p of doc.products) console.log(`  ${p.id.padEnd(44)} ${p.availability.padEnd(12)} AED ${p.prices.AED ? (p.prices.AED / 100).toLocaleString("en-GB") : "-"}  USD ${p.prices.USD ? (p.prices.USD / 100).toLocaleString("en-GB") : "-"}`);
  process.exit(0);
}
if (process.env.NODE_ENV === "production" && !process.argv.includes("--allow-production")) {
  console.error("Refusing to write in production without --allow-production.");
  process.exit(1);
}
const { getDb } = await import("../src/server/db/prisma.ts");
const db = getDb();
try {
  const stats = await seedTresbizzCatalogue(db, doc, { confirmResaleAgreement: process.argv.includes("--confirm-resale-agreement"), refreshPrices: process.argv.includes("--refresh-prices") });
  console.log(`Done: ${stats.created} created, ${stats.existing} already present, ${stats.pricesWritten} prices written.`);
} finally {
  await db.$disconnect();
}

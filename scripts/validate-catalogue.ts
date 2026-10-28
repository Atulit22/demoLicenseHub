// Validates a catalogue directory (products.json, categories.json, publishers.json): a staged one as
// written by import-catalogue.ts (per-product rules, referential integrity, uniqueness) or an approved
// one as written by approve-catalogue.ts (the same consistency check the storefront runs at startup).
//
//   node scripts/validate-catalogue.ts [dir]      (default data/catalogue/staging)
//
// Exit code 1 if any error is found; warnings are listed but do not fail.

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { assertConsistent } from "../src/lib/catalogue/repository.ts";
import type { Catalogue } from "./catalogue/types.ts";
import { validateCatalogue, validateProduct } from "./catalogue/validate.ts";

function load<T>(dir: string, name: string): T {
  return JSON.parse(readFileSync(join(dir, name), "utf8")) as T;
}

function main(): number {
  const dir = resolve(process.argv[2] ?? "data/catalogue/staging");
  let catalogue: Catalogue;
  try {
    catalogue = {
      products: load(dir, "products.json"),
      categories: load(dir, "categories.json"),
      publishers: load(dir, "publishers.json"),
    };
  } catch (e) {
    console.error(`Cannot read the catalogue in ${dir}: ${(e as Error).message}`);
    return 2;
  }

  const first = (catalogue.products as unknown as Record<string, unknown>[])[0];
  if (first && !("licence" in first)) {
    try {
      assertConsistent(catalogue as never);
      console.log(`Approved catalogue: ${catalogue.products.length} products, ${catalogue.categories.length} categories, ${catalogue.publishers.length} publishers: consistent`);
      return 0;
    } catch (e) {
      console.error(`Approved catalogue is not servable: ${(e as Error).message}`);
      return 1;
    }
  }

  let errors = 0;
  let warnings = 0;
  const show = (where: string, level: string, code: string, message: string) => console.log(`  ${level.padEnd(7)} ${where}: [${code}] ${message}`);
  for (const p of catalogue.products) {
    for (const i of validateProduct(p)) {
      if (i.level === "error") errors++;
      else warnings++;
      show(p.slug, i.level, i.code, i.message);
    }
  }
  for (const r of validateCatalogue(catalogue)) {
    for (const i of r.issues) {
      // Product-level errors were already printed above; show only dataset-level findings here.
      if (/^(id|slug)-duplicate|-unknown|-unused|image-shared/.test(i.code)) {
        if (i.level === "error") errors++;
        else warnings++;
        show(r.location, i.level, i.code, i.message);
      }
    }
  }
  console.log(`\n${catalogue.products.length} products, ${catalogue.categories.length} categories, ${catalogue.publishers.length} publishers: ${errors} errors, ${warnings} warnings`);
  return errors > 0 ? 1 : 0;
}

process.exitCode = main();

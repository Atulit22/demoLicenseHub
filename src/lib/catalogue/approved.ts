// Reads the approved catalogue written by `npm run catalogue:approve`.
// Server-only (node:fs). Never import this from a client component.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CatalogueData } from "@/types/catalogue";

function readArray(dir: string, file: string): unknown[] {
  const path = join(dir, file);
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new Error(`Approved catalogue: cannot read ${path}: ${(e as Error).message}`);
  }
  if (!Array.isArray(data)) throw new Error(`Approved catalogue: ${path} must be a JSON array`);
  return data;
}

/**
 * Returns null when no approved catalogue exists (the caller falls back to the temporary samples).
 * When one exists but is broken this throws: a half-readable catalogue must fail the build rather
 * than quietly serve the samples.
 */
export function loadApprovedCatalogue(dir: string): CatalogueData | null {
  if (!existsSync(join(dir, "products.json"))) return null;
  return {
    products: readArray(dir, "products.json") as CatalogueData["products"],
    publishers: readArray(dir, "publishers.json") as CatalogueData["publishers"],
    categories: readArray(dir, "categories.json") as CatalogueData["categories"],
  };
}

/**
 * Where the approved catalogue JSON lives. It is the SEED / IMPORT / REFERENCE source (npm run db:seed, the importer,
 * tests): the storefront does NOT read it at runtime. CATALOGUE_APPROVED_DIR points tools at another directory.
 */
export const APPROVED_DIR = process.env.CATALOGUE_APPROVED_DIR ?? join(process.cwd(), "data", "catalogue", "approved");

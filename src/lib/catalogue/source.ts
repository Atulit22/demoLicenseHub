// Chooses the catalogue the storefront serves. Server-only.
//
//   PostgreSQL (src/server/repositories/storefrontCatalogue.ts)  <- the runtime source of truth, always
//   data/catalogue/approved/*.json                                <- seed / import / reference data only (see approved.ts)
//
// There is no fallback to the JSON files: a missing database fails loudly instead of serving a stale copy, so an
// administrator's change can never be hidden behind an old file. Tests inject a repository with setCatalogueRepository().

import { getDb } from "@/server/db/prisma";
import { createStorefrontRepository } from "@/server/repositories/storefrontCatalogue";
import type { CatalogueRepository } from "./repository";

export { APPROVED_DIR } from "./approved";

let override: CatalogueRepository | null = null;
let repository: CatalogueRepository | null = null;

export function getRepository(): CatalogueRepository {
  if (override) return override;
  return (repository ??= createStorefrontRepository(getDb()));
}

/** True while a test repository is injected (index.ts then skips the Next cache). */
export const hasRepositoryOverride = (): boolean => override !== null;

/** Test seam: serve this repository instead of PostgreSQL (null restores the default). */
export function setCatalogueRepository(repo: CatalogueRepository | null): void {
  override = repo;
}

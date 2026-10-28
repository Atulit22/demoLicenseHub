// Seeds a catalogue into a database that is still on an OLD schema (before the storefront-catalogue migration), the
// way the seed worked in earlier phases: only columns that existed then. Upgrade tests use it to prove that a real,
// already-seeded database survives later migrations and is then completed by the current seed. Test-only.

import type { SyncPlan } from "../commerce/catalogueSync";

type Sql = (text: string, values?: unknown[]) => Promise<unknown>;

export async function seedLegacyCatalogue(sql: Sql, plan: SyncPlan): Promise<void> {
  const id = (kind: string, key: string) => `legacy_${kind}_${key}`;
  for (const p of plan.publishers) await sql(`INSERT INTO "Publisher" (id, slug, name, description, "updatedAt") VALUES ($1,$2,$3,$4, now())`, [id("pub", p.slug), p.slug, p.name, p.description]);
  for (const c of plan.categories) {
    await sql(`INSERT INTO "Category" (id, slug, name, description, "updatedAt") VALUES ($1,$2,$3,$4, now())`, [id("cat", c.slug), c.slug, c.name, c.description]);
    for (const s of c.subcategories) await sql(`INSERT INTO "Subcategory" (id, "categoryId", slug, name) VALUES ($1,$2,$3,$4)`, [id("sub", `${c.slug}_${s.slug}`), id("cat", c.slug), s.slug, s.name]);
  }
  for (const f of plan.families) {
    await sql(`INSERT INTO "ProductFamily" (id, "catalogueFamilyId", "publisherId", "categoryId", "subcategoryId", "updatedAt") VALUES ($1,$2,$3,$4,$5, now())`, [
      id("fam", f.catalogueFamilyId), f.catalogueFamilyId, id("pub", f.publisherSlug), id("cat", f.categorySlug), f.subcategorySlug ? id("sub", `${f.categorySlug}_${f.subcategorySlug}`) : null,
    ]);
  }
  for (const v of plan.variants) {
    await sql(
      `INSERT INTO "ProductVariant" (id, "catalogueProductId", "familyId", slug, name, "variantLabel", "shortDescription", description, features, platforms, "licenceType", "termMonths", devices, "devicesUnlimited", users, region, status, origin, availability, images, "sourceName", "sourceUrl", "sourceImportedAt", "updatedAt")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::"LicenceType",$12,$13,$14,$15,$16,'inactive','reference','unknown',$17::jsonb,$18,$19,$20, now())`,
      [id("var", v.catalogueProductId), v.catalogueProductId, id("fam", v.catalogueFamilyId), v.slug, v.name, v.variantLabel, v.shortDescription, v.description, v.features, v.platforms, v.licenceType, v.termMonths, v.devices, v.devicesUnlimited, v.users, v.region, JSON.stringify(v.images), v.sourceName, v.sourceUrl, v.sourceImportedAt],
    );
  }
}

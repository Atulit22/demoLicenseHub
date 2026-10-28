// Writes a SyncPlan (commerce/catalogueSync.ts) to PostgreSQL as REFERENCE-ONLY records. The approved catalogue JSON
// is only the seed/import source: once rows exist, PostgreSQL is the runtime source of truth the storefront reads.
//
// Idempotent and non-destructive: rows are matched by stable catalogue ids; running it twice changes nothing.
//   - A new product is created as `reference` / `inactive` / `unknown` availability with NO price, stock, SKU or supplier.
//   - An EXISTING product is never demoted or overwritten: status, origin, availability, stock, SKU, slug, tax class, prices,
//     supplier mappings and inventory are never touched. Its descriptive fields are only FILLED when they are still empty.
//   - `refresh: true` (db:seed -- --refresh) additionally re-copies the descriptive fields of products that are still
//     `reference` origin, e.g. after the reference catalogue was corrected. Commercial records are never refreshed.
//   - Relations are added when missing, never removed (an administrator's links survive a re-seed).

import type { PrismaClient } from "../db/prisma";
import { inTransaction, type Prisma } from "../db/prisma";
import type { SyncPlan } from "../commerce/catalogueSync";

export interface SeedOptions {
  refresh?: boolean;
}

export interface SeedStats {
  variantsCreated: number;
  variantsFilled: number;
  relationsCreated: number;
}

const REQUIREMENT_KEYS = ["general", "minimum", "recommended"];
const isEmpty = (v: unknown): boolean => {
  if (v === null || v === undefined || v === "") return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o);
    // {} and the all-empty requirements document both count as "nothing recorded".
    return keys.length === 0 || (keys.every((k) => REQUIREMENT_KEYS.includes(k)) && keys.every((k) => Array.isArray(o[k]) && (o[k] as unknown[]).length === 0));
  }
  return false;
};

export async function seedReferenceCatalogue(client: PrismaClient, plan: SyncPlan, options: SeedOptions = {}): Promise<SeedStats> {
  const stats: SeedStats = { variantsCreated: 0, variantsFilled: 0, relationsCreated: 0 };
  await inTransaction(
    client,
    async (tx) => {
      const refresh = options.refresh === true;
      for (const [i, p] of plan.publishers.entries()) {
        await tx.publisher.upsert({ where: { slug: p.slug }, create: { ...p, position: i }, update: refresh ? { name: p.name, description: p.description, position: i } : {} });
      }
      const subIds = new Map<string, string>();
      const catIds = new Map<string, string>();
      for (const [i, c] of plan.categories.entries()) {
        const cat = await tx.category.upsert({ where: { slug: c.slug }, create: { slug: c.slug, name: c.name, description: c.description, position: i }, update: refresh ? { name: c.name, description: c.description, position: i } : {} });
        catIds.set(c.slug, cat.id);
        for (const [j, s] of c.subcategories.entries()) {
          const sub = await tx.subcategory.upsert({ where: { categoryId_slug: { categoryId: cat.id, slug: s.slug } }, create: { categoryId: cat.id, slug: s.slug, name: s.name, position: j }, update: refresh ? { name: s.name, position: j } : {} });
          subIds.set(`${c.slug}/${s.slug}`, sub.id);
        }
      }
      const pubIds = new Map((await tx.publisher.findMany({ select: { id: true, slug: true } })).map((p) => [p.slug, p.id]));
      const famIds = new Map<string, string>();
      for (const f of plan.families) {
        const data = { publisherId: pubIds.get(f.publisherSlug)!, categoryId: catIds.get(f.categorySlug)!, subcategoryId: f.subcategorySlug ? (subIds.get(`${f.categorySlug}/${f.subcategorySlug}`) ?? null) : null };
        const fam = await tx.productFamily.upsert({ where: { catalogueFamilyId: f.catalogueFamilyId }, create: { catalogueFamilyId: f.catalogueFamilyId, ...data }, update: refresh ? data : {} });
        famIds.set(f.catalogueFamilyId, fam.id);
      }

      const variantIds = new Map<string, string>();
      for (const v of plan.variants) {
        const { catalogueFamilyId, publisherSlug, categorySlug, subcategorySlug, slugAliases, relations, ...row } = v;
        void publisherSlug; void categorySlug; void subcategorySlug; void relations;
        const json = { images: row.images as Prisma.InputJsonValue, requirements: row.requirements as unknown as Prisma.InputJsonValue, provenance: row.provenance as unknown as Prisma.InputJsonValue };
        // Descriptive fields: what the catalogue says about the product. Never a price, status, availability, stock or SKU.
        const content: Record<string, unknown> = {
          name: row.name, variantLabel: row.variantLabel, shortDescription: row.shortDescription, description: row.description,
          features: row.features, platforms: row.platforms, edition: row.edition, architecture: row.architecture, included: row.included,
          activation: row.activation, regionNote: row.regionNote, licenceType: row.licenceType, termMonths: row.termMonths, devices: row.devices,
          devicesUnlimited: row.devicesUnlimited, users: row.users, region: row.region, badges: row.badges,
          sourceName: row.sourceName, sourceUrl: row.sourceUrl, sourceImportedAt: row.sourceImportedAt, ...json,
        };
        const existing = await tx.productVariant.findUnique({ where: { catalogueProductId: row.catalogueProductId } });
        let id: string;
        if (!existing) {
          const created = await tx.productVariant.create({ data: { ...row, ...json, familyId: famIds.get(catalogueFamilyId)! }, select: { id: true } });
          id = created.id;
          stats.variantsCreated++;
        } else {
          id = existing.id;
          const current = existing as unknown as Record<string, unknown>;
          const patch: Record<string, unknown> = {};
          const overwrite = refresh && existing.origin === "reference";
          for (const [k, val] of Object.entries(content)) if (overwrite || (isEmpty(current[k]) && !isEmpty(val))) patch[k] = val;
          // Enumerations and flags whose default is not "empty": only a plan value that differs from the default can fill.
          if (existing.kind === "licence" && row.kind !== "licence") patch.kind = row.kind;
          if (overwrite) patch.kind = row.kind;
          if (!existing.featured && row.featured) patch.featured = true;
          if (overwrite) patch.featured = row.featured;
          if (overwrite) patch.familyId = famIds.get(catalogueFamilyId)!;
          const changed = Object.keys(patch).filter((k) => JSON.stringify(patch[k]) !== JSON.stringify(current[k]));
          if (changed.length) {
            await tx.productVariant.update({ where: { id }, data: Object.fromEntries(changed.map((k) => [k, patch[k]])) as Prisma.ProductVariantUncheckedUpdateInput, select: { id: true } });
            stats.variantsFilled++;
          }
        }
        variantIds.set(row.catalogueProductId, id);
        for (const alias of slugAliases) await tx.productSlugAlias.upsert({ where: { slug: alias }, create: { slug: alias, variantId: id }, update: { variantId: id } });
      }

      for (const v of plan.variants) {
        const fromId = variantIds.get(v.catalogueProductId)!;
        for (const rel of v.relations) {
          const toId = variantIds.get(rel.toCatalogueProductId);
          if (!toId || toId === fromId) continue;
          const key = { fromId_toId_kind: { fromId, toId, kind: rel.kind } };
          const had = await tx.productRelation.findUnique({ where: key, select: { id: true } });
          if (!had) {
            await tx.productRelation.create({ data: { fromId, toId, kind: rel.kind, position: rel.position } });
            stats.relationsCreated++;
          } else if (refresh) await tx.productRelation.update({ where: key, data: { position: rel.position } });
        }
      }
    },
    1,
  );
  return stats;
}

// The Tresbizz commercial catalogue, imported from data/catalogue/tresbizz/pdf-catalogue.json (a transcription of pages 3 and 4 of
// "Tresbizz Technologies - Company Profile & Product Directory (2).pdf", the client's authoritative price list).
//
//   - Every product is origin "commercial", status "active", taxClass "standard" (the PDF says 5% VAT applies in the UAE; the rate itself lives in
//     TAX_RULES_JSON, never here). Prices EXCLUDE VAT (taxInclusive false).
//   - One VariantPrice row per currency the document lists: AED (the list price) and USD (the document's USD equivalent). The storefront sells in ONE
//     currency (src/lib/currency.ts), so the two are never mixed in a cart, an order or a payment.
//   - A product the document marks out of stock is created out_of_stock with no price: it cannot be bought and is never shown as available.
//   - No licence keys are stored. Fulfilment is manual (staff deliver the key by email and mark the order fulfilled).
//   - The supplier record "Tresbizz manual sourcing" is the resale-authorisation gate every commercial product passes through. It is created with
//     agreementConfirmed = FALSE: nothing is sellable until the owner confirms the supplier agreements (Admin > Suppliers), or the importer is run
//     with confirmResaleAgreement: true by someone who has them on file.
//   - Idempotent: rows are matched by their stable ids. An existing product's commercial fields are not overwritten unless refreshPrices is set.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inTransaction, type PrismaClient } from "../db/prisma";

export interface TresbizzProduct {
  id: string;
  slug: string;
  name: string;
  variantLabel: string;
  publisher: string;
  category: string;
  subcategory: string | null;
  licenceType: "subscription" | "perpetual" | "second_hand" | null;
  termMonths: number | null;
  devices: number | null;
  availability: "in_stock" | "out_of_stock";
  /** ISO currency -> integer minor units, excluding VAT. Empty = the document lists no price. */
  prices: Record<string, number>;
  pdfPage: number;
  shortDescription: string | null;
}

export interface TresbizzCatalogue {
  source: string;
  publishers: { slug: string; name: string }[];
  categories: { slug: string; name: string; description?: string }[];
  subcategories: { category: string; slug: string; name: string }[];
  supplier: { slug: string; name: string; type: "internal" };
  products: TresbizzProduct[];
}

export const TRESBIZZ_SOURCE_NAME = "Tresbizz Product Directory (PDF)";

export function loadTresbizzCatalogue(dir = join(process.cwd(), "data", "catalogue", "tresbizz")): TresbizzCatalogue {
  const doc = JSON.parse(readFileSync(join(dir, "pdf-catalogue.json"), "utf8")) as TresbizzCatalogue;
  validateTresbizzCatalogue(doc);
  return doc;
}

/** Structural checks that protect the money: whole positive cents, only known currencies, no price on an out-of-stock item, unique ids. */
export function validateTresbizzCatalogue(doc: TresbizzCatalogue): void {
  const ids = new Set<string>();
  const slugs = new Set<string>();
  for (const p of doc.products) {
    if (ids.has(p.id) || slugs.has(p.slug)) throw new Error(`duplicate product ${p.id}`);
    ids.add(p.id);
    slugs.add(p.slug);
    for (const [cur, cents] of Object.entries(p.prices)) {
      if (!["AED", "USD"].includes(cur)) throw new Error(`${p.id}: unexpected currency ${cur}`);
      if (!Number.isSafeInteger(cents) || cents <= 0 || cents % 100 !== 0) throw new Error(`${p.id}: ${cur} price must be whole currency units in cents`);
    }
    const hasPrice = Object.keys(p.prices).length > 0;
    if (p.availability === "out_of_stock" && hasPrice) throw new Error(`${p.id}: an out-of-stock product carries no price in the source`);
    if (p.availability === "in_stock" && !(p.prices.AED && p.prices.USD)) throw new Error(`${p.id}: an orderable product needs both the AED and the USD price from the source`);
  }
}

export interface TresbizzSeedOptions {
  /** Mark the supplier agreement confirmed. Default false: the owner decides, in Admin > Suppliers. */
  confirmResaleAgreement?: boolean;
  /** Re-apply the document's prices and availability to products that already exist (otherwise they are left as an administrator set them). */
  refreshPrices?: boolean;
}

export interface TresbizzSeedStats {
  created: number;
  existing: number;
  pricesWritten: number;
}

export async function seedTresbizzCatalogue(client: PrismaClient, doc: TresbizzCatalogue, opts: TresbizzSeedOptions = {}): Promise<TresbizzSeedStats> {
  validateTresbizzCatalogue(doc);
  const stats: TresbizzSeedStats = { created: 0, existing: 0, pricesWritten: 0 };
  await inTransaction(client, async (tx) => {
    for (const p of doc.publishers) await tx.publisher.upsert({ where: { slug: p.slug }, create: { slug: p.slug, name: p.name }, update: {} });
    for (const c of doc.categories) await tx.category.upsert({ where: { slug: c.slug }, create: { slug: c.slug, name: c.name, description: c.description }, update: {} });
    for (const s of doc.subcategories) {
      const cat = await tx.category.findUniqueOrThrow({ where: { slug: s.category }, select: { id: true } });
      await tx.subcategory.upsert({ where: { categoryId_slug: { categoryId: cat.id, slug: s.slug } }, create: { categoryId: cat.id, slug: s.slug, name: s.name }, update: {} });
    }
    const supplier = await tx.supplier.upsert({
      where: { slug: doc.supplier.slug },
      create: { slug: doc.supplier.slug, name: doc.supplier.name, type: doc.supplier.type, agreementConfirmed: opts.confirmResaleAgreement === true },
      update: opts.confirmResaleAgreement === true ? { agreementConfirmed: true } : {},
    });
    const pubIds = new Map((await tx.publisher.findMany({ select: { id: true, slug: true } })).map((x) => [x.slug, x.id]));
    const catIds = new Map((await tx.category.findMany({ select: { id: true, slug: true } })).map((x) => [x.slug, x.id]));

    for (const p of doc.products) {
      const categoryId = catIds.get(p.category);
      const publisherId = pubIds.get(p.publisher);
      if (!categoryId || !publisherId) throw new Error(`${p.id}: unknown publisher or category`);
      const sub = p.subcategory ? await tx.subcategory.findUnique({ where: { categoryId_slug: { categoryId, slug: p.subcategory } }, select: { id: true } }) : null;
      if (p.subcategory && !sub) throw new Error(`${p.id}: unknown subcategory ${p.category}/${p.subcategory}`);
      const family = await tx.productFamily.upsert({
        where: { catalogueFamilyId: `family-${p.id}` },
        create: { catalogueFamilyId: `family-${p.id}`, publisherId, categoryId, subcategoryId: sub?.id ?? null },
        update: {},
      });
      let variant = await tx.productVariant.findUnique({ where: { catalogueProductId: p.id }, select: { id: true } });
      const fresh = !variant;
      if (!variant) {
        variant = await tx.productVariant.create({
          data: {
            catalogueProductId: p.id, familyId: family.id, slug: p.slug, name: p.name, variantLabel: p.variantLabel, shortDescription: p.shortDescription,
            platforms: p.publisher === "microsoft" || p.publisher === "autodesk" ? ["Windows"] : [],
            licenceType: p.licenceType, termMonths: p.termMonths, devices: p.devices, taxClass: "standard",
            status: "active", origin: "commercial", availability: p.availability,
            availabilityText: p.availability === "out_of_stock" ? "Out of stock" : null,
            deliveryNote: "Delivered by email by the Tresbizz team after your order is reviewed.",
            sourceName: TRESBIZZ_SOURCE_NAME, sourceImportedAt: new Date(),
            provenance: { commercial: { source: TRESBIZZ_SOURCE_NAME, pdfPage: p.pdfPage, verified: true } },
          },
          select: { id: true },
        });
        stats.created++;
      } else {
        stats.existing++;
        if (opts.refreshPrices) await tx.productVariant.update({ where: { id: variant.id }, data: { availability: p.availability, availabilityText: p.availability === "out_of_stock" ? "Out of stock" : null } });
      }
      if (fresh || opts.refreshPrices) {
        for (const [currency, cents] of Object.entries(p.prices)) {
          await tx.variantPrice.upsert({
            where: { variantId_currency: { variantId: variant.id, currency } },
            create: { variantId: variant.id, currency, sellingPriceCents: cents, priceBasis: "licensehub", taxInclusive: false },
            update: { sellingPriceCents: cents, priceBasis: "licensehub", taxInclusive: false },
          });
          stats.pricesWritten++;
        }
      }
      const mapped = await tx.supplierProduct.findFirst({ where: { supplierId: supplier.id, variantId: variant.id }, select: { id: true } });
      if (!mapped) await tx.supplierProduct.create({ data: { supplierId: supplier.id, supplierSku: p.id, supplierName: `${p.name} (${p.variantLabel})`, variantId: variant.id, mappingStatus: "mapped" } });
    }
  }, 1, 600_000); // one attempt; 10 min: a seed run over a slow network link makes hundreds of round trips
  return stats;
}

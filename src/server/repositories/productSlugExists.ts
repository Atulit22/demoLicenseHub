// Does a storefront product page exist for this slug? One indexed lookup, used by the proxy (src/proxy.ts) so an unknown slug answers a real HTTP 404.
// Why the proxy: the product page streams from inside <Suspense> (Cache Components), so by the time its own notFound() runs the response already began
// with status 200 and can no longer change it (Next docs: "Calling notFound() after streaming has started"). The check has to run before the page.
//
// It must agree with what the page shows: the same visibility rule as the catalogue read (storefrontCatalogue.ts `VISIBLE_PRISMA`), and a retired slug
// (ProductSlugAlias) counts as existing because the page redirects it to the current URL. Draft, pending and discontinued products do not exist here.

import type { Prisma } from "../../../generated/prisma/client";
import type { PrismaClient } from "../db/prisma";
import { hideTestFixtures, TEST_FIXTURE_SOURCE } from "./fixtureVisibility";

/** Keep identical to `VISIBLE_PRISMA` in storefrontCatalogue.ts (a test compares what both accept). */
export const VISIBLE_VARIANT: Prisma.ProductVariantWhereInput = { OR: [{ origin: "reference", status: { in: ["active", "inactive"] } }, { origin: "commercial", status: "active" }] };

/** Longer than any real slug (the admin form allows 80): refused without touching the database. The database, not a pattern, decides everything else, so no real product can be turned away by a stricter guess. */
export const MAX_SLUG_LENGTH = 200;

export async function productSlugExists(db: Pick<PrismaClient, "productVariant" | "productSlugAlias">, slug: string): Promise<boolean> {
  if (slug.length === 0 || slug.length > MAX_SLUG_LENGTH) return false;
  const alias = await db.productSlugAlias.findUnique({ where: { slug }, select: { variantId: true } });
  const found = await db.productVariant.findFirst({ where: { AND: [VISIBLE_VARIANT, ...(hideTestFixtures() ? [{ OR: [{ sourceName: null }, { sourceName: { not: TEST_FIXTURE_SOURCE } }] }] : []), { OR: [{ slug }, ...(alias ? [{ id: alias.variantId }] : [])] }] }, select: { id: true } });
  return found !== null;
}

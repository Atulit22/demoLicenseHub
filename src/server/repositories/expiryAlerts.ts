// Announcing unsold stock that is approaching (or past) its supplier-confirmed expiry (rule D-10, decision of 17 Nov 2026).
//
// What counts: a key that is still UNSOLD (available, or a reservation that has lapsed) and has a RECORDED expiry at or before now + the warning period
// (BusinessSettings.expiryWarningDays). Keys with no recorded expiry are never considered: no date is calculated or guessed. Keys already sold are not stock.
//
// No duplicates: each (key, warning period, recorded expiry) is written to LicenceExpiryAlert by ONE statement that skips rows already there, and only the
// rows it actually inserted are reported. The same key therefore announces once per period; a corrected expiry date, or a different warning period, is a new
// period and announces again. The caller runs this inside the transaction that queues the email and raises the exception, so a key is marked as announced
// only if the announcement was recorded. Nothing returned or stored here is a key, ciphertext or fingerprint.

import { Prisma, type PrismaClient } from "../db/prisma";
import { expiryCutoff } from "../../lib/expiryWindow";

export interface ExpiringStockRow {
  variantId: string;
  name: string;
  variantLabel: string | null;
  sku: string | null;
  /** Newly announced keys whose recorded expiry is still ahead. */
  expiring: number;
  /** Newly announced keys whose recorded expiry has already passed: unsold, and they can no longer be sold. */
  expired: number;
  /** The earliest recorded expiry among the newly announced keys. */
  earliestExpiresAt: Date;
  /** Unsold keys of this product still sellable AFTER the warning period (no expiry recorded, or later than the cutoff). 0 means the product will run out. */
  sellableBeyond: number;
}

type Tx = Pick<PrismaClient, "$queryRaw">;

export async function announceExpiringStock(tx: Tx, now: Date, warningDays: number): Promise<ExpiringStockRow[]> {
  const cutoff = expiryCutoff(now, warningDays);
  const rows = await tx.$queryRaw<{ variantId: string; name: string; variantLabel: string | null; sku: string | null; expiring: number; expired: number; earliest: Date; sellableBeyond: number }[]>(Prisma.sql`
    WITH due AS (
      SELECT l.id, l."expiresAt" FROM "LicenceInventory" l
      WHERE (l.status = 'available' OR (l.status = 'reserved' AND l."reservedUntil" <= ${now}))
        AND l."expiresAt" IS NOT NULL AND l."expiresAt" <= ${cutoff}
    ), fresh AS (
      INSERT INTO "LicenceExpiryAlert" (id, "inventoryId", "periodDays", "expiresAt")
      SELECT gen_random_uuid()::text, d.id, ${warningDays}::int, d."expiresAt" FROM due d
      ON CONFLICT ("inventoryId", "periodDays", "expiresAt") DO NOTHING
      RETURNING "inventoryId", "expiresAt"
    )
    SELECT v.id AS "variantId", v.name, v."variantLabel", v.sku,
           COUNT(*) FILTER (WHERE f."expiresAt" > ${now})::int AS expiring,
           COUNT(*) FILTER (WHERE f."expiresAt" <= ${now})::int AS expired,
           MIN(f."expiresAt") AS earliest,
           (SELECT COUNT(*)::int FROM "LicenceInventory" s
             WHERE s."variantId" = v.id
               AND (s.status = 'available' OR (s.status = 'reserved' AND s."reservedUntil" <= ${now}))
               AND (s."expiresAt" IS NULL OR s."expiresAt" > ${cutoff})) AS "sellableBeyond"
    FROM fresh f
    JOIN "LicenceInventory" l ON l.id = f."inventoryId"
    JOIN "ProductVariant" v ON v.id = l."variantId"
    GROUP BY v.id
    ORDER BY MIN(f."expiresAt"), v.name`);
  return rows.map((r) => ({ variantId: r.variantId, name: r.name, variantLabel: r.variantLabel, sku: r.sku, expiring: r.expiring, expired: r.expired, earliestExpiresAt: new Date(r.earliest), sellableBeyond: r.sellableBeyond }));
}

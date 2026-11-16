-- Supplier-confirmed expiry of a licence key (business rule D-10). Additive only: two nullable columns and one check; existing rows keep NULL
-- ("no expiry recorded"), so nothing changes for keys stocked before this migration.
--   expiresAt  the UTC instant the supplier confirmed the licence ends. A key whose expiresAt has passed is never sold (it is excluded from
--              every "available" count and from reservation), and is shown to its owner as expired. Nothing ever extends it automatically.
--   expiryRef  where the supplier confirmed it (invoice, order or email reference). Required whenever expiresAt is set.
-- Rollback (manual): ALTER TABLE "LicenceInventory" DROP CONSTRAINT "LicenceInventory_expiry_confirmed", DROP COLUMN "expiresAt", DROP COLUMN "expiryRef";

ALTER TABLE "LicenceInventory" ADD COLUMN "expiresAt" TIMESTAMP(3), ADD COLUMN "expiryRef" TEXT;
ALTER TABLE "LicenceInventory" ADD CONSTRAINT "LicenceInventory_expiry_confirmed" CHECK (("expiresAt" IS NULL) = ("expiryRef" IS NULL));

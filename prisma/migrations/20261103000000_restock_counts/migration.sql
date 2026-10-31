-- Restocking (Part 1): what an import file contained, and a per-product low-stock threshold. Additive only: four nullable
-- columns, no data is written and no existing row, column or constraint is changed. Applies cleanly to an empty database
-- and to one that already holds licence inventory and batches.
--
-- "LicenceBatch"."rowsTotal / rowsDuplicate / rowsInvalid" are the file's row counts at commit time (keyCount, which already
-- exists, is the number imported). Batches recorded before this migration have NULL here ("not recorded"), never a guess.
-- "ProductVariant"."lowStockThreshold": NULL = use the application default (10 available keys).
--
-- Rollback (manual; Prisma has no down migrations). Safe at any time, it only loses these figures:
--   ALTER TABLE "LicenceBatch" DROP COLUMN "rowsTotal", DROP COLUMN "rowsDuplicate", DROP COLUMN "rowsInvalid";
--   ALTER TABLE "ProductVariant" DROP COLUMN "lowStockThreshold";

-- AlterTable
ALTER TABLE "LicenceBatch" ADD COLUMN "rowsTotal" INTEGER, ADD COLUMN "rowsDuplicate" INTEGER, ADD COLUMN "rowsInvalid" INTEGER;
ALTER TABLE "ProductVariant" ADD COLUMN "lowStockThreshold" INTEGER;

-- Integrity checks the application also enforces.
ALTER TABLE "LicenceBatch" ADD CONSTRAINT "LicenceBatch_rows_nonnegative" CHECK (
  ("rowsTotal" IS NULL OR "rowsTotal" >= 0) AND ("rowsDuplicate" IS NULL OR "rowsDuplicate" >= 0) AND ("rowsInvalid" IS NULL OR "rowsInvalid" >= 0)
);
ALTER TABLE "ProductVariant" ADD CONSTRAINT "ProductVariant_lowStockThreshold_range" CHECK ("lowStockThreshold" IS NULL OR ("lowStockThreshold" >= 0 AND "lowStockThreshold" <= 1000000));

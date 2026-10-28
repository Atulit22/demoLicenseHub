-- Home page "Best Sellers" tab. ADDITIVE ONLY: one column with a default, nothing dropped, rewritten or backfilled.
-- An administrator ticks "Best seller" on a product (admin audit logged); the storefront shelf lists those products.
--
-- Rollback (manual; loses the flags only):
--   ALTER TABLE "ProductVariant" DROP COLUMN "bestSeller";

-- AlterTable
ALTER TABLE "ProductVariant" ADD COLUMN "bestSeller" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "ProductVariant_bestSeller_idx" ON "ProductVariant"("bestSeller");

-- Storefront catalogue in PostgreSQL. ADDITIVE ONLY: new columns have defaults, nothing is dropped, rewritten or
-- backfilled, so it applies to an existing (seeded) database without data loss. The storefront reads these columns;
-- `npm run db:seed` fills them from the approved catalogue (fill-only for existing rows).
--   ProductVariant: edition, kind, architecture, included, requirements, activation, regionNote, availabilityText,
--                   deliveryNote, featured, badges, provenance (field-group provenance, see schema.prisma)
--   ProductRelation: ordered related / recommended / bundle / upgrade links between variants
--   Publisher / Category / Subcategory: position (display order)
--
-- Rollback (manual; loses the new data only):
--   DROP TABLE "ProductRelation";
--   ALTER TABLE "ProductVariant" DROP COLUMN "activation", DROP COLUMN "architecture", DROP COLUMN "availabilityText", DROP COLUMN "badges",
--     DROP COLUMN "deliveryNote", DROP COLUMN "edition", DROP COLUMN "featured", DROP COLUMN "included", DROP COLUMN "kind",
--     DROP COLUMN "provenance", DROP COLUMN "regionNote", DROP COLUMN "requirements";
--   ALTER TABLE "Publisher" DROP COLUMN "position"; ALTER TABLE "Category" DROP COLUMN "position"; ALTER TABLE "Subcategory" DROP COLUMN "position";
--   DROP TYPE "RelationKind"; DROP TYPE "ProductKind";

-- CreateEnum
CREATE TYPE "ProductKind" AS ENUM ('licence', 'upgrade', 'bundle');

-- CreateEnum
CREATE TYPE "RelationKind" AS ENUM ('related', 'recommended', 'bundle', 'upgrade');

-- AlterTable
ALTER TABLE "Publisher" ADD COLUMN     "position" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Category" ADD COLUMN     "position" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Subcategory" ADD COLUMN     "position" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "ProductVariant" ADD COLUMN     "activation" TEXT,
ADD COLUMN     "architecture" TEXT,
ADD COLUMN     "availabilityText" TEXT,
ADD COLUMN     "badges" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "deliveryNote" TEXT,
ADD COLUMN     "edition" TEXT,
ADD COLUMN     "featured" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "included" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "kind" "ProductKind" NOT NULL DEFAULT 'licence',
ADD COLUMN     "provenance" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "regionNote" TEXT,
ADD COLUMN     "requirements" JSONB NOT NULL DEFAULT '{"general":[],"minimum":[],"recommended":[]}';

-- CreateTable
CREATE TABLE "ProductRelation" (
    "id" TEXT NOT NULL,
    "fromId" TEXT NOT NULL,
    "toId" TEXT NOT NULL,
    "kind" "RelationKind" NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ProductRelation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProductRelation_fromId_kind_position_idx" ON "ProductRelation"("fromId", "kind", "position");

-- CreateIndex
CREATE INDEX "ProductRelation_toId_idx" ON "ProductRelation"("toId");

-- CreateIndex
CREATE UNIQUE INDEX "ProductRelation_fromId_toId_kind_key" ON "ProductRelation"("fromId", "toId", "kind");

-- CreateIndex
CREATE INDEX "ProductVariant_featured_idx" ON "ProductVariant"("featured");

-- AddForeignKey
ALTER TABLE "ProductRelation" ADD CONSTRAINT "ProductRelation_fromId_fkey" FOREIGN KEY ("fromId") REFERENCES "ProductVariant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductRelation" ADD CONSTRAINT "ProductRelation_toId_fkey" FOREIGN KEY ("toId") REFERENCES "ProductVariant"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Integrity: a variant is never related to itself.
ALTER TABLE "ProductRelation" ADD CONSTRAINT "ProductRelation_not_self" CHECK ("fromId" <> "toId");

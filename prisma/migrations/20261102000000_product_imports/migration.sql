-- Admin bulk product import history (roadmap section 7). Additive only: one enum, one new table, one nullable column on
-- "ProductVariant" with its foreign key and index. No existing row, column or constraint is changed and no data is written:
-- products that already exist simply have no import ("importId" IS NULL). It applies cleanly to an empty database and to
-- one that already holds the catalogue.
--
-- A ProductImport never holds the uploaded file or any cell value: only counts, the file name and the column mapping.
-- Importer details are copies, not a foreign key, like the audit log. An import cannot be deleted while products still
-- point at it (ON DELETE RESTRICT).
--
-- Rollback (manual; Prisma has no down migrations). Safe at any time, it only loses the import history:
--   ALTER TABLE "ProductVariant" DROP COLUMN "importId"; DROP TABLE "ProductImport"; DROP TYPE "ProductImportStatus";

-- CreateEnum
CREATE TYPE "ProductImportStatus" AS ENUM ('completed', 'rolled_back');

-- CreateTable
CREATE TABLE "ProductImport" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "importedById" TEXT NOT NULL,
    "importedByEmail" TEXT NOT NULL,
    "sourceName" TEXT,
    "format" TEXT NOT NULL,
    "rowCount" INTEGER NOT NULL,
    "createdCount" INTEGER NOT NULL,
    "rejectedCount" INTEGER NOT NULL,
    "status" "ProductImportStatus" NOT NULL DEFAULT 'completed',
    "mapping" JSONB NOT NULL DEFAULT '{}',
    "rolledBackAt" TIMESTAMP(3),
    "rolledBackById" TEXT,
    "rolledBackByEmail" TEXT,
    "rollbackReason" TEXT,

    CONSTRAINT "ProductImport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProductImport_createdAt_id_idx" ON "ProductImport"("createdAt" DESC, "id");

-- AlterTable
ALTER TABLE "ProductVariant" ADD COLUMN "importId" TEXT;

-- CreateIndex
CREATE INDEX "ProductVariant_importId_idx" ON "ProductVariant"("importId");

-- AddForeignKey
ALTER TABLE "ProductVariant" ADD CONSTRAINT "ProductVariant_importId_fkey" FOREIGN KEY ("importId") REFERENCES "ProductImport"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Integrity checks the application also enforces.
ALTER TABLE "ProductImport" ADD CONSTRAINT "ProductImport_format_known" CHECK ("format" IN ('csv', 'xlsx'));
ALTER TABLE "ProductImport" ADD CONSTRAINT "ProductImport_counts_nonnegative" CHECK ("rowCount" >= 0 AND "createdCount" >= 0 AND "rejectedCount" >= 0);
ALTER TABLE "ProductImport" ADD CONSTRAINT "ProductImport_rollback_recorded" CHECK (("status" = 'rolled_back') = ("rolledBackAt" IS NOT NULL));

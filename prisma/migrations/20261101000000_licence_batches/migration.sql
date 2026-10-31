-- Licence import batches (roadmap section 11, per-batch provenance). Additive only: one new table, one nullable column
-- and its foreign key and index. No existing row, column or constraint is changed and no data is written: keys stocked
-- before this migration simply have no batch ("batchId" IS NULL). It applies cleanly to an empty database and to one
-- that already holds licence inventory.
--
-- A batch never holds a key, a ciphertext or a fingerprint. Importer details are copies, not a foreign key, like the
-- audit log, so the record survives any later change to the administrator's account. A batch cannot be deleted while
-- keys still point at it (ON DELETE RESTRICT).
--
-- Rollback (manual; Prisma has no down migrations). Safe at any time, it only loses the provenance:
--   ALTER TABLE "LicenceInventory" DROP COLUMN "batchId"; DROP TABLE "LicenceBatch";

-- CreateTable
CREATE TABLE "LicenceBatch" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "importedById" TEXT NOT NULL,
    "importedByEmail" TEXT NOT NULL,
    "purchaseReference" TEXT,
    "acquisitionCostCents" INTEGER,
    "currency" CHAR(3),
    "sourceName" TEXT,
    "keyCount" INTEGER NOT NULL,

    CONSTRAINT "LicenceBatch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LicenceBatch_createdAt_id_idx" ON "LicenceBatch"("createdAt" DESC, "id");

-- AlterTable
ALTER TABLE "LicenceInventory" ADD COLUMN "batchId" TEXT;

-- CreateIndex
CREATE INDEX "LicenceInventory_batchId_idx" ON "LicenceInventory"("batchId");

-- AddForeignKey
ALTER TABLE "LicenceInventory" ADD CONSTRAINT "LicenceInventory_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "LicenceBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Integrity checks the application also enforces: a cost is a non-negative amount with a currency, or neither.
ALTER TABLE "LicenceBatch" ADD CONSTRAINT "LicenceBatch_cost_nonnegative" CHECK ("acquisitionCostCents" IS NULL OR "acquisitionCostCents" >= 0);
ALTER TABLE "LicenceBatch" ADD CONSTRAINT "LicenceBatch_cost_has_currency" CHECK (("acquisitionCostCents" IS NULL) = ("currency" IS NULL));
ALTER TABLE "LicenceBatch" ADD CONSTRAINT "LicenceBatch_keyCount_nonnegative" CHECK ("keyCount" >= 0);

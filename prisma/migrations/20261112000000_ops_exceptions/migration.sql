-- Operations exceptions (M1: C2, C4, D2 raise them; E1 grows them). Additive only: one enum, one table, indexes. No existing data changes.
--
-- Rollback (manual): DROP TABLE "OpsException"; DROP TYPE "OpsExceptionStatus";   (loses the exception history, so export it first)

-- CreateEnum
CREATE TYPE "OpsExceptionStatus" AS ENUM ('open', 'resolved');

-- CreateTable
CREATE TABLE "OpsException" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "status" "OpsExceptionStatus" NOT NULL DEFAULT 'open',
    "summary" TEXT NOT NULL,
    "orderId" TEXT,
    "paymentId" TEXT,
    "detail" JSONB NOT NULL DEFAULT '{}',
    "dedupeKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "resolvedBy" TEXT,
    "resolutionNote" TEXT,

    CONSTRAINT "OpsException_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OpsException_dedupeKey_key" ON "OpsException"("dedupeKey");

-- CreateIndex
CREATE INDEX "OpsException_status_createdAt_idx" ON "OpsException"("status", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "OpsException_orderId_idx" ON "OpsException"("orderId");

-- A resolved exception says when it was resolved, and an open one never does.
ALTER TABLE "OpsException" ADD CONSTRAINT "OpsException_resolved_has_time" CHECK (("status" = 'resolved') = ("resolvedAt" IS NOT NULL));

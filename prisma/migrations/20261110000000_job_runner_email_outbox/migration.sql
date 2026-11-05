-- Background job ledger and the transactional email outbox (M1: I7, G1). Additive only: two enums, two tables, indexes.
-- No existing row, column or constraint is changed. Applies cleanly to an empty database and to one that already holds data.
--
-- Rollback (manual; Prisma has no down migrations). It only loses job history and unsent mail, so export or drain first:
--   DROP TABLE "JobRun"; DROP TABLE "EmailOutbox"; DROP TYPE "JobRunStatus"; DROP TYPE "EmailOutboxStatus";

-- CreateEnum
CREATE TYPE "JobRunStatus" AS ENUM ('running', 'succeeded', 'failed');

-- CreateEnum
CREATE TYPE "EmailOutboxStatus" AS ENUM ('pending', 'sending', 'sent', 'dead');

-- CreateTable
CREATE TABLE "JobRun" (
    "id" TEXT NOT NULL,
    "jobName" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "status" "JobRunStatus" NOT NULL DEFAULT 'running',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseUntil" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),
    "durationMs" INTEGER,
    "summary" JSONB,
    "error" TEXT,

    CONSTRAINT "JobRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailOutbox" (
    "id" TEXT NOT NULL,
    "template" TEXT NOT NULL,
    "toEmail" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "textBody" TEXT NOT NULL,
    "htmlBody" TEXT,
    "dedupeKey" TEXT,
    "orderId" TEXT,
    "status" "EmailOutboxStatus" NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedUntil" TIMESTAMP(3),
    "providerMessageId" TEXT,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "EmailOutbox_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "JobRun_jobName_startedAt_idx" ON "JobRun"("jobName", "startedAt" DESC);

-- CreateIndex
CREATE INDEX "JobRun_startedAt_idx" ON "JobRun"("startedAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "EmailOutbox_dedupeKey_key" ON "EmailOutbox"("dedupeKey");

-- CreateIndex
CREATE INDEX "EmailOutbox_status_nextAttemptAt_idx" ON "EmailOutbox"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "EmailOutbox_orderId_idx" ON "EmailOutbox"("orderId");

-- Overlap protection: at most one run of a job may be in progress. A concurrent second trigger fails to insert and is skipped.
CREATE UNIQUE INDEX "JobRun_one_running_per_job" ON "JobRun" ("jobName") WHERE "status" = 'running';

-- A message that was delivered has a delivery time; a dead or pending one never claims to have been sent.
ALTER TABLE "EmailOutbox" ADD CONSTRAINT "EmailOutbox_sent_has_time" CHECK (("status" = 'sent') = ("sentAt" IS NOT NULL));
ALTER TABLE "EmailOutbox" ADD CONSTRAINT "EmailOutbox_attempts_nonnegative" CHECK ("attempts" >= 0);

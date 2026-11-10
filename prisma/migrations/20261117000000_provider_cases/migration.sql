-- Provider cases: refunds and disputes at the payment provider that LicenseHub did not make (detection and a refund hold only).
-- Additive only: one enum, one table, indexes, two CHECK constraints. No existing table or row is changed and nothing is backfilled:
-- a case exists only because a verified event arrived after this migration, and a payment is attached only when proven.
--
-- Order of deployment: run this migration BEFORE the application version that reads or writes the table (and before subscribing the
-- Stripe webhook endpoint to the new events). Mixed versions are safe in either order of rollout of web instances: an older instance
-- ignores the new events (answers 200, as before) and never reads the table, so it simply does not hold refunds; a newer instance
-- needs the table. Hold-enforcing code and the table must therefore both be live before relying on the hold.
--
-- Rollback (manual, after deploying the previous application version): DROP TABLE "ProviderCase"; DROP TYPE "ProviderCaseStatus";
-- Dropping the table LOSES every hold and every case, so export the table first and re-check each held payment at the provider.

-- CreateEnum
CREATE TYPE "ProviderCaseStatus" AS ENUM ('open', 'resolved');

-- CreateTable
CREATE TABLE "ProviderCase" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "providerObjectId" TEXT NOT NULL,
    "classification" TEXT NOT NULL,
    "status" "ProviderCaseStatus" NOT NULL DEFAULT 'open',
    "paymentId" TEXT,
    "orderId" TEXT,
    "providerChargeId" TEXT,
    "providerIntentId" TEXT,
    "amountCents" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "providerStatus" TEXT NOT NULL,
    "reason" TEXT,
    "dueBy" TIMESTAMP(3),
    "holdsPayment" BOOLEAN NOT NULL DEFAULT false,
    "observedAt" TIMESTAMP(3) NOT NULL,
    "lastEventId" TEXT NOT NULL,
    "notification" TEXT NOT NULL DEFAULT 'none',
    "resolvedAt" TIMESTAMP(3),
    "resolvedBy" TEXT,
    "resolutionNote" TEXT,
    "resolvedProviderStatus" TEXT,
    "detail" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderCase_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ProviderCase_provider_kind_providerObjectId_key" ON "ProviderCase"("provider", "kind", "providerObjectId");

-- CreateIndex
CREATE INDEX "ProviderCase_paymentId_status_idx" ON "ProviderCase"("paymentId", "status");

-- CreateIndex
CREATE INDEX "ProviderCase_status_createdAt_idx" ON "ProviderCase"("status", "createdAt" DESC);

-- A hold always belongs to one payment, and a resolved case says when it was resolved (an open one never does).
ALTER TABLE "ProviderCase" ADD CONSTRAINT "ProviderCase_hold_has_payment" CHECK ((NOT "holdsPayment") OR "paymentId" IS NOT NULL);
ALTER TABLE "ProviderCase" ADD CONSTRAINT "ProviderCase_resolved_has_time" CHECK (("status" = 'resolved') = ("resolvedAt" IS NOT NULL));

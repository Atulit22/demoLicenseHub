-- Licence reports: a customer says a licence key they were shown does not work, through a support ticket; an administrator decides.
-- Additive only: one table, indexes, foreign keys, CHECK constraints and one partial unique index. No existing table or row is changed and
-- nothing is backfilled (there is no history to infer: nobody could report a key before this).
--
-- What a decision does (application code, one transaction under the order lock; see src/server/repositories/licenceReports.ts):
--   replaced     the reported key becomes LicenceInventory.status = 'invalid' (never returned to the pool, never resold) and its assignment gets
--                revokedAt; a different 'available' key of the SAME product is assigned to the same order line; the customer reveals it as usual.
--   invalidated  the same, without a replacement (for example nothing in stock): the order line then holds no live key, so a refund of it
--                no longer meets the revealed-key rule (which only concerns live, delivered keys).
--   declined     nothing about the key changes.
--
-- Order of deployment: run this migration BEFORE the application version that serves the report endpoints. An older application version
-- never reads or writes the table, so it is unaffected (it simply has no report feature). A key a newer version invalidated stays invalid
-- under an older version: the lifecycle rules (assigned/delivered -> invalid) already exist.
--
-- Rollback (manual, after deploying the previous application version): DROP TABLE "LicenceReport";
-- This loses the reports and who decided them (the audit log and the support ticket keep the history), NOT the effect of a decision: keys
-- already invalidated stay invalid and replacement assignments stay in place.

-- CreateTable
CREATE TABLE "LicenceReport" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "assignmentId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "decisionNote" TEXT,
    "decidedByEmail" TEXT,
    "decidedAt" TIMESTAMP(3),
    "replacementAssignmentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LicenceReport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LicenceReport_ticketId_key" ON "LicenceReport"("ticketId");

-- CreateIndex
CREATE UNIQUE INDEX "LicenceReport_replacementAssignmentId_key" ON "LicenceReport"("replacementAssignmentId");

-- CreateIndex
CREATE INDEX "LicenceReport_status_createdAt_idx" ON "LicenceReport"("status", "createdAt");

-- CreateIndex
CREATE INDEX "LicenceReport_assignmentId_idx" ON "LicenceReport"("assignmentId");

-- CreateIndex
CREATE INDEX "LicenceReport_orderId_idx" ON "LicenceReport"("orderId");

-- AddForeignKey
ALTER TABLE "LicenceReport" ADD CONSTRAINT "LicenceReport_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "SupportTicket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LicenceReport" ADD CONSTRAINT "LicenceReport_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LicenceReport" ADD CONSTRAINT "LicenceReport_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "LicenceAssignment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LicenceReport" ADD CONSTRAINT "LicenceReport_replacementAssignmentId_fkey" FOREIGN KEY ("replacementAssignmentId") REFERENCES "LicenceAssignment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- A report is in one of these states; a decided one says when, and an open one never does. A replacement exists only on a replaced report.
ALTER TABLE "LicenceReport" ADD CONSTRAINT "LicenceReport_status_valid" CHECK ("status" IN ('open', 'replaced', 'invalidated', 'declined', 'withdrawn'));
ALTER TABLE "LicenceReport" ADD CONSTRAINT "LicenceReport_decided_has_time" CHECK (("status" IN ('open', 'withdrawn')) OR "decidedAt" IS NOT NULL);
ALTER TABLE "LicenceReport" ADD CONSTRAINT "LicenceReport_replacement_only_when_replaced" CHECK ("replacementAssignmentId" IS NULL OR "status" = 'replaced');

-- At most one OPEN report per key: two customers' tabs, or a double click, cannot stack reports on the same assignment.
CREATE UNIQUE INDEX "LicenceReport_one_open_per_assignment" ON "LicenceReport"("assignmentId") WHERE "status" = 'open';

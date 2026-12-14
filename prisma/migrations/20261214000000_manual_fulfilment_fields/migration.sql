-- Manual fulfilment (no stored licence keys): the customer's checkout note, the team's internal fulfilment note,
-- whether activation was required, and who marked the order fulfilled and when.
-- Additive and nullable: existing orders keep NULL. Rollback:
--   ALTER TABLE "Order" DROP COLUMN "customerNote", DROP COLUMN "fulfilmentNote", DROP COLUMN "activationRequired", DROP COLUMN "fulfilledAt", DROP COLUMN "fulfilledBy";
ALTER TABLE "Order" ADD COLUMN "customerNote" TEXT,
ADD COLUMN "fulfilmentNote" TEXT,
ADD COLUMN "activationRequired" BOOLEAN,
ADD COLUMN "fulfilledAt" TIMESTAMP(3),
ADD COLUMN "fulfilledBy" TEXT;

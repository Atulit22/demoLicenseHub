-- The customer's phone number from checkout, for the team notification. Additive and nullable: existing orders keep NULL.
-- Rollback: ALTER TABLE "Order" DROP COLUMN "customerPhone";
ALTER TABLE "Order" ADD COLUMN "customerPhone" TEXT;

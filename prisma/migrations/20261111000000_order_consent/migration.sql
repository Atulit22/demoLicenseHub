-- Checkout consent (A4). Additive only: five nullable columns on "Order". No existing row or constraint changes; orders placed before
-- this migration simply have no consent recorded (NULL), which the admin console shows as "not recorded".
--
-- Rollback (manual): ALTER TABLE "Order" DROP COLUMN "termsVersion", DROP COLUMN "termsAcceptedAt", DROP COLUMN "withdrawalAckVersion",
--   DROP COLUMN "withdrawalAckAt", DROP COLUMN "consentIpHash";   (this loses the recorded consents, so export them first)

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "consentIpHash" TEXT,
ADD COLUMN     "termsAcceptedAt" TIMESTAMP(3),
ADD COLUMN     "termsVersion" TEXT,
ADD COLUMN     "withdrawalAckAt" TIMESTAMP(3),
ADD COLUMN     "withdrawalAckVersion" TEXT;

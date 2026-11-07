-- Discount codes (coupons). Additive only: two new tables, one nullable column on "Order" and one defaulted column on "OrderItem".
-- Existing orders keep discountCents = 0 on every line, which is exactly what they were sold at.
--
-- Rollback (manual, loses the redemption ledger, so export it first):
--   DROP TABLE "CouponRedemption"; DROP TABLE "Coupon"; DROP TYPE "CouponKind";
--   ALTER TABLE "Order" DROP COLUMN "couponCode"; ALTER TABLE "OrderItem" DROP COLUMN "discountCents";

-- CreateEnum
CREATE TYPE "CouponKind" AS ENUM ('percent', 'fixed');

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "couponCode" TEXT;

-- AlterTable
ALTER TABLE "OrderItem" ADD COLUMN     "discountCents" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "Coupon" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "description" TEXT,
    "kind" "CouponKind" NOT NULL,
    "percentBps" INTEGER,
    "amountCents" INTEGER,
    "currency" CHAR(3),
    "minSubtotalCents" INTEGER,
    "publisherId" TEXT,
    "categoryId" TEXT,
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "maxRedemptions" INTEGER,
    "maxPerCustomer" INTEGER,
    "firstOrderOnly" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Coupon_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CouponRedemption" (
    "id" TEXT NOT NULL,
    "couponId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "discountCents" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CouponRedemption_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Coupon_code_key" ON "Coupon"("code");

-- CreateIndex
CREATE INDEX "Coupon_active_idx" ON "Coupon"("active");

-- CreateIndex
CREATE UNIQUE INDEX "CouponRedemption_orderId_key" ON "CouponRedemption"("orderId");

-- CreateIndex
CREATE INDEX "CouponRedemption_couponId_customerId_idx" ON "CouponRedemption"("couponId", "customerId");

-- AddForeignKey
ALTER TABLE "Coupon" ADD CONSTRAINT "Coupon_publisherId_fkey" FOREIGN KEY ("publisherId") REFERENCES "Publisher"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Coupon" ADD CONSTRAINT "Coupon_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CouponRedemption" ADD CONSTRAINT "CouponRedemption_couponId_fkey" FOREIGN KEY ("couponId") REFERENCES "Coupon"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CouponRedemption" ADD CONSTRAINT "CouponRedemption_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Integrity: the database refuses a coupon whose amounts contradict its kind, and a negative discount anywhere.
ALTER TABLE "Coupon" ADD CONSTRAINT "Coupon_code_format" CHECK ("code" ~ '^[A-Z0-9_-]{3,40}$');
ALTER TABLE "Coupon" ADD CONSTRAINT "Coupon_kind_amounts" CHECK (
  ("kind" = 'percent' AND "percentBps" BETWEEN 1 AND 9000 AND "amountCents" IS NULL AND "currency" IS NULL)
  OR ("kind" = 'fixed' AND "amountCents" > 0 AND "currency" IS NOT NULL AND "percentBps" IS NULL)
);
ALTER TABLE "Coupon" ADD CONSTRAINT "Coupon_limits_positive" CHECK (
  ("minSubtotalCents" IS NULL OR "minSubtotalCents" >= 0) AND ("maxRedemptions" IS NULL OR "maxRedemptions" > 0) AND ("maxPerCustomer" IS NULL OR "maxPerCustomer" > 0)
);
ALTER TABLE "Coupon" ADD CONSTRAINT "Coupon_window_ordered" CHECK ("startsAt" IS NULL OR "endsAt" IS NULL OR "startsAt" < "endsAt");
ALTER TABLE "CouponRedemption" ADD CONSTRAINT "CouponRedemption_discount_positive" CHECK ("discountCents" > 0);
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_discount_nonnegative" CHECK ("discountCents" >= 0);

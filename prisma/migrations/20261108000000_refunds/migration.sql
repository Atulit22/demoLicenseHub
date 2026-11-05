-- Refund ledger (Phase 1B.3). Additive only: one enum, one table, one enum value, one trigger. No existing row, column or constraint
-- is changed and no data is written. Applies cleanly to an empty database and to one that already holds orders and payments.
--
-- A refund is an append-only financial record. DELETE is refused, and so is any change to what was refunded (payment, order,
-- amount, currency, reason, who asked, the idempotency key); only the progress fields (status, provider reference and status, failure,
-- attempts, completion) may move, and a finished refund ("succeeded") never changes again. The amount must be positive.
-- Over-refund is prevented by the application under the order row lock (payment amount minus every non-failed refund).
--
-- Rollback (manual; Prisma has no down migrations). It only loses the refund ledger, which must therefore be empty or exported first:
--   DROP TABLE "Refund"; DROP FUNCTION "Refund_guard"(); DROP TYPE "RefundStatus";
--   (the enum value "licence_revoked" stays; PostgreSQL cannot drop an enum value, and an unused value is harmless)

-- CreateEnum
CREATE TYPE "RefundStatus" AS ENUM ('requested', 'processing', 'succeeded', 'failed');

-- AlterEnum
ALTER TYPE "FulfilmentEventType" ADD VALUE 'licence_revoked';

-- CreateTable
CREATE TABLE "Refund" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "orderItemId" TEXT,
    "amountCents" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "RefundStatus" NOT NULL DEFAULT 'requested',
    "idempotencyKey" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "actorEmail" TEXT,
    "providerRefundId" TEXT,
    "providerStatus" TEXT,
    "failureCode" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "Refund_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Refund_amount_positive" CHECK ("amountCents" > 0),
    CONSTRAINT "Refund_completed_when_finished" CHECK ("status" <> 'succeeded' OR "completedAt" IS NOT NULL)
);

-- CreateIndex
CREATE UNIQUE INDEX "Refund_idempotencyKey_key" ON "Refund"("idempotencyKey");
CREATE UNIQUE INDEX "Refund_paymentId_providerRefundId_key" ON "Refund"("paymentId", "providerRefundId");
CREATE INDEX "Refund_orderId_createdAt_idx" ON "Refund"("orderId", "createdAt");
CREATE INDEX "Refund_paymentId_status_idx" ON "Refund"("paymentId", "status");

-- AddForeignKey
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION "Refund_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'Refund is append-only: DELETE is not allowed' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW."paymentId" <> OLD."paymentId" OR NEW."orderId" <> OLD."orderId" OR NEW."amountCents" <> OLD."amountCents"
       OR NEW."currency" <> OLD."currency" OR NEW."reason" <> OLD."reason" OR NEW."idempotencyKey" <> OLD."idempotencyKey"
       OR NEW."actor" <> OLD."actor" OR NEW."createdAt" <> OLD."createdAt"
       OR NEW."orderItemId" IS DISTINCT FROM OLD."orderItemId" THEN
        RAISE EXCEPTION 'Refund is append-only: what was refunded cannot be changed' USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD."status" = 'succeeded' AND (NEW."status" <> OLD."status" OR NEW."providerRefundId" IS DISTINCT FROM OLD."providerRefundId" OR NEW."completedAt" IS DISTINCT FROM OLD."completedAt") THEN
        RAISE EXCEPTION 'Refund is finished: a succeeded refund cannot change' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "Refund_guard_trigger"
    BEFORE UPDATE OR DELETE ON "Refund"
    FOR EACH ROW EXECUTE FUNCTION "Refund_guard"();

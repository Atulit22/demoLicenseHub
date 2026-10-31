-- Fulfilment trail (Part 2). Additive only: one enum, one table, one trigger function. No existing row, column or constraint
-- is changed and no data is written. Applies cleanly to an empty database and to one that already holds orders and keys.
--
-- One row per fulfilment-relevant step: keys reserved, keys assigned (an assigned key is SOLD), keys delivered (first shown to
-- the customer), reservation released, order fulfilled, fulfilment failed. Written in the same transaction as the change it
-- describes. "detail" carries counts and key row ids, never a key, ciphertext or fingerprint. The ids are copies, not foreign
-- keys, so the trail survives any later change to the order. Append-only like AdminAuditLog: UPDATE and DELETE are refused.
--
-- Rollback (manual; Prisma has no down migrations). Safe at any time, it only loses the trail:
--   DROP TABLE "FulfilmentEvent"; DROP FUNCTION "FulfilmentEvent_append_only"(); DROP TYPE "FulfilmentEventType";

-- CreateEnum
CREATE TYPE "FulfilmentEventType" AS ENUM ('licence_reserved', 'licence_assigned', 'licence_delivered', 'reservation_released', 'order_fulfilled', 'fulfilment_failed');

-- CreateTable
CREATE TABLE "FulfilmentEvent" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "orderId" TEXT NOT NULL,
    "orderItemId" TEXT,
    "type" "FulfilmentEventType" NOT NULL,
    "actor" TEXT NOT NULL,
    "detail" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "FulfilmentEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FulfilmentEvent_orderId_createdAt_idx" ON "FulfilmentEvent"("orderId", "createdAt");

CREATE FUNCTION "FulfilmentEvent_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'FulfilmentEvent is append-only: % is not allowed', TG_OP USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER "FulfilmentEvent_no_update_delete"
    BEFORE UPDATE OR DELETE ON "FulfilmentEvent"
    FOR EACH ROW EXECUTE FUNCTION "FulfilmentEvent_append_only"();

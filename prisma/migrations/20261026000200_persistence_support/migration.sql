-- Persistence support (phase 4). Additive only: new nullable columns, new indexes, one new CHECK. No data is
-- deleted or rewritten, so it applies cleanly to an existing, seeded database.
--
-- Rollback (manual; Prisma has no down migrations). Safe while no orders or reservations use the new columns:
--   ALTER TABLE "LicenceInventory" DROP CONSTRAINT "LicenceInventory_reserved_has_item";
--   DROP INDEX "Cart_status_expiresAt_idx"; DROP INDEX "LicenceInventory_reservedForOrderItemId_idx";
--   ALTER TABLE "LicenceInventory" DROP CONSTRAINT "LicenceInventory_reservedForOrderItemId_fkey";
--   ALTER TABLE "LicenceInventory" DROP COLUMN "reservedForOrderItemId";
--   DROP INDEX "Order_customerId_idempotencyKey_key"; ALTER TABLE "Order" DROP COLUMN "idempotencyKey";

-- Safe retries of "create order": the same (customer, key) can exist once. NULL keys never collide.
ALTER TABLE "Order" ADD COLUMN "idempotencyKey" TEXT;
CREATE UNIQUE INDEX "Order_customerId_idempotencyKey_key" ON "Order"("customerId", "idempotencyKey");

-- Which order item a reserved/assigned licence is held for.
ALTER TABLE "LicenceInventory" ADD COLUMN "reservedForOrderItemId" TEXT;
ALTER TABLE "LicenceInventory" ADD CONSTRAINT "LicenceInventory_reservedForOrderItemId_fkey"
  FOREIGN KEY ("reservedForOrderItemId") REFERENCES "OrderItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "LicenceInventory_reservedForOrderItemId_idx" ON "LicenceInventory"("reservedForOrderItemId");

-- A reservation always says for whom and until when. (Existing rows are all 'available' or none exist.)
ALTER TABLE "LicenceInventory" ADD CONSTRAINT "LicenceInventory_reserved_has_item"
  CHECK ("status" <> 'reserved' OR ("reservedUntil" IS NOT NULL AND "reservedForOrderItemId" IS NOT NULL));

-- Expiring stale carts scans open carts by expiry.
CREATE INDEX "Cart_status_expiresAt_idx" ON "Cart"("status", "expiresAt");

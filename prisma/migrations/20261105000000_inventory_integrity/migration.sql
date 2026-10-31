-- Inventory integrity (Part 3). Two CHECK constraints that make impossible key states unrepresentable. No data is written.
--
--   "LicenceInventory_available_is_free"  an available key carries no reservation (no expiry, no order line).
--   "LicenceInventory_sold_has_item"      a sold key (assigned or delivered) always names the order line it was sold on.
--
-- Added NOT VALID: PostgreSQL checks every new and every updated row immediately, but does not scan or reject rows that already
-- exist, so this migration cannot fail on a database that holds older data. Once the existing rows are known to be clean, run:
--   ALTER TABLE "LicenceInventory" VALIDATE CONSTRAINT "LicenceInventory_available_is_free";
--   ALTER TABLE "LicenceInventory" VALIDATE CONSTRAINT "LicenceInventory_sold_has_item";
--
-- Rollback (manual; Prisma has no down migrations). Safe at any time:
--   ALTER TABLE "LicenceInventory" DROP CONSTRAINT "LicenceInventory_available_is_free", DROP CONSTRAINT "LicenceInventory_sold_has_item";

ALTER TABLE "LicenceInventory" ADD CONSTRAINT "LicenceInventory_available_is_free"
  CHECK ("status" <> 'available' OR ("reservedUntil" IS NULL AND "reservedForOrderItemId" IS NULL)) NOT VALID;

ALTER TABLE "LicenceInventory" ADD CONSTRAINT "LicenceInventory_sold_has_item"
  CHECK ("status" NOT IN ('assigned', 'delivered') OR "reservedForOrderItemId" IS NOT NULL) NOT VALID;

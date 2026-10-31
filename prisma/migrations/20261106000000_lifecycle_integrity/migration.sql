-- Licence lifecycle integrity (pre-checkout audit). Validates the two CHECK constraints that 20261105000000 added NOT VALID, and
-- adds two row triggers for the rules a CHECK cannot express because they look at another table. No data is written.
--
-- Why the earlier constraints were NOT VALID: so that migration could not fail on a database holding older rows. Every new and
-- updated row has been checked since then. VALIDATE CONSTRAINT now scans the existing rows; if any violates a rule this migration
-- FAILS and changes nothing (PostgreSQL migrations here run in one transaction), which is the point: such a row is corrupt and needs a
-- person to look at it, not a silent pass. Find them with:
--   SELECT id, status FROM "LicenceInventory" WHERE status = 'available' AND ("reservedUntil" IS NOT NULL OR "reservedForOrderItemId" IS NOT NULL);
--   SELECT id, status FROM "LicenceInventory" WHERE status IN ('assigned','delivered') AND "reservedForOrderItemId" IS NULL;
--
-- New rules (all enforced in the database, so no code path, script or manual UPDATE can break them):
--   1. A sold key (assigned or delivered) has an assignment row. (A new key cannot be inserted already sold.)
--   2. A key that has an assignment can never be available or reserved again: a sold key cannot go back on sale.
--      revoked and invalid stay reachable; they are the lifecycle's terminal states.
--   3. An assignment links a key to a line of the SAME product, and only to the line the key is held for.
--
-- Rollback (manual; Prisma has no down migrations). Safe at any time, it only loses the protection:
--   DROP TRIGGER "LicenceInventory_lifecycle_guard" ON "LicenceInventory"; DROP FUNCTION "LicenceInventory_lifecycle_guard"();
--   DROP TRIGGER "LicenceAssignment_consistency_guard" ON "LicenceAssignment"; DROP FUNCTION "LicenceAssignment_consistency_guard"();
--   (the two constraints may stay validated; to undo that too, drop and re-add them NOT VALID as in 20261105000000)

ALTER TABLE "LicenceInventory" VALIDATE CONSTRAINT "LicenceInventory_available_is_free";
ALTER TABLE "LicenceInventory" VALIDATE CONSTRAINT "LicenceInventory_sold_has_item";

CREATE FUNCTION "LicenceInventory_lifecycle_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    has_assignment boolean;
BEGIN
    SELECT EXISTS (SELECT 1 FROM "LicenceAssignment" a WHERE a."inventoryId" = NEW.id) INTO has_assignment;
    IF NEW.status IN ('assigned', 'delivered') AND NOT has_assignment THEN
        RAISE EXCEPTION 'a sold licence key (%) needs an assignment to an order line', NEW.status USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status IN ('available', 'reserved') AND has_assignment THEN
        RAISE EXCEPTION 'a sold licence key cannot go back on sale (it has an assignment)' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "LicenceInventory_lifecycle_guard"
    BEFORE INSERT OR UPDATE OF "status" ON "LicenceInventory"
    FOR EACH ROW EXECUTE FUNCTION "LicenceInventory_lifecycle_guard"();

CREATE FUNCTION "LicenceAssignment_consistency_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    key_variant text;
    key_item text;
    line_variant text;
BEGIN
    SELECT l."variantId", l."reservedForOrderItemId" INTO key_variant, key_item FROM "LicenceInventory" l WHERE l.id = NEW."inventoryId";
    SELECT i."variantId" INTO line_variant FROM "OrderItem" i WHERE i.id = NEW."orderItemId";
    IF key_variant IS DISTINCT FROM line_variant THEN
        RAISE EXCEPTION 'a licence key can only be assigned to an order line for the same product' USING ERRCODE = 'check_violation';
    END IF;
    IF key_item IS DISTINCT FROM NEW."orderItemId" THEN
        RAISE EXCEPTION 'a licence key can only be assigned to the order line it is held for' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "LicenceAssignment_consistency_guard"
    BEFORE INSERT OR UPDATE OF "orderItemId", "inventoryId" ON "LicenceAssignment"
    FOR EACH ROW EXECUTE FUNCTION "LicenceAssignment_consistency_guard"();

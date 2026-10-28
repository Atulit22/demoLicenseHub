-- Administration foundation (phase 6). Additive only: one new table, one trigger function and some indexes.
-- No existing column, constraint or row is changed, and no data is written: the audit table starts empty, and no
-- administrator, product, price, supplier, order or licence is created here. It applies cleanly to an empty
-- database and to a Phase 5 database that already holds the 38 reference products.
--
-- AdminAuditLog is append-only. The trigger below refuses UPDATE and DELETE on it, so neither the application nor
-- an ad-hoc statement can quietly rewrite history. It does not stop TRUNCATE or DROP, or a superuser who disables
-- the trigger: the application's database role must not be granted DELETE, TRUNCATE or ALTER on this table
-- (docs/ADMIN.md, "Audit log").
--
-- Rollback (manual; Prisma has no down migrations). Safe at any time, it only loses the audit history:
--   DROP TABLE "AdminAuditLog"; DROP FUNCTION "AdminAuditLog_append_only"();
--   DROP INDEX "Customer_createdAt_idx", "Order_createdAt_idx", "Payment_createdAt_idx", "LicenceInventory_status_idx";

-- CreateTable
CREATE TABLE "AdminAuditLog" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "adminId" TEXT NOT NULL,
    "adminEmail" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT,
    "correlationId" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "AdminAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AdminAuditLog_createdAt_id_idx" ON "AdminAuditLog"("createdAt" DESC, "id");

-- CreateIndex
CREATE INDEX "AdminAuditLog_adminId_createdAt_idx" ON "AdminAuditLog"("adminId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "AdminAuditLog_entityType_entityId_idx" ON "AdminAuditLog"("entityType", "entityId");

-- CreateIndex
CREATE INDEX "AdminAuditLog_action_idx" ON "AdminAuditLog"("action");

-- Bounded text, so a bug cannot store an unbounded blob in a column that is read by a list screen.
ALTER TABLE "AdminAuditLog" ADD CONSTRAINT "AdminAuditLog_shape" CHECK (
    char_length("action") BETWEEN 1 AND 100
    AND char_length("entityType") BETWEEN 1 AND 100
    AND ("entityId" IS NULL OR char_length("entityId") <= 200)
    AND ("correlationId" IS NULL OR char_length("correlationId") <= 100)
    AND jsonb_typeof("metadata") = 'object'
);

-- Append-only: history is never edited or removed through SQL either.
CREATE FUNCTION "AdminAuditLog_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'AdminAuditLog is append-only: % is not allowed', TG_OP USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER "AdminAuditLog_no_update_delete"
    BEFORE UPDATE OR DELETE ON "AdminAuditLog"
    FOR EACH ROW EXECUTE FUNCTION "AdminAuditLog_append_only"();

-- Indexes for the admin list screens (newest first), so they stay fast as the tables grow.
-- CreateIndex
CREATE INDEX "Customer_createdAt_idx" ON "Customer"("createdAt");

-- CreateIndex
CREATE INDEX "Order_createdAt_idx" ON "Order"("createdAt");

-- CreateIndex
CREATE INDEX "Payment_createdAt_idx" ON "Payment"("createdAt");

-- CreateIndex
CREATE INDEX "LicenceInventory_status_idx" ON "LicenceInventory"("status");

-- Records which staff member assigned each licence key (manual key selection at order approval).
-- Additive and nullable: existing rows keep NULL. Rollback: ALTER TABLE "LicenceAssignment" DROP COLUMN "assignedBy";
ALTER TABLE "LicenceAssignment" ADD COLUMN "assignedBy" TEXT;

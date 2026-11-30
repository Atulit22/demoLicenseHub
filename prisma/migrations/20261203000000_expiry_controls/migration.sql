-- Expiry controls (follows 20261202000000_licence_expiry). Additive only.
--   1. LicenceAccessLog.action may also be 'reveal_blocked_expired': a customer asked to see a key whose supplier-confirmed term had ended before it was
--      ever shown. The attempt is recorded like every other access; no key is returned.
--   2. BusinessSettings.expiryWarningDays: how many days before a recorded expiry unsold stock is flagged to the operators (default 30, 1 to 365).
--   3. LicenceExpiryAlert: one row per (key, warning period, recorded expiry date) that has been announced, so the same key is never announced twice for the
--      same period; a corrected expiry date or a different warning period is a new period and may announce again. Holds ids and dates only, never a key.
-- Rollback (manual):
--   DROP TABLE "LicenceExpiryAlert";
--   ALTER TABLE "BusinessSettings" DROP CONSTRAINT "BusinessSettings_expiry_warning_range", DROP COLUMN "expiryWarningDays";
--   ALTER TABLE "LicenceAccessLog" DROP CONSTRAINT "LicenceAccessLog_action_check";
--   ALTER TABLE "LicenceAccessLog" ADD CONSTRAINT "LicenceAccessLog_action_check" CHECK ("action" IN ('reveal', 'reveal_denied'));   -- only when no 'reveal_blocked_expired' rows exist

ALTER TABLE "LicenceAccessLog" DROP CONSTRAINT "LicenceAccessLog_action_check";
ALTER TABLE "LicenceAccessLog" ADD CONSTRAINT "LicenceAccessLog_action_check" CHECK ("action" IN ('reveal', 'reveal_denied', 'reveal_blocked_expired'));

ALTER TABLE "BusinessSettings" ADD COLUMN "expiryWarningDays" INTEGER NOT NULL DEFAULT 30;
ALTER TABLE "BusinessSettings" ADD CONSTRAINT "BusinessSettings_expiry_warning_range" CHECK ("expiryWarningDays" BETWEEN 1 AND 365);

CREATE TABLE "LicenceExpiryAlert" (
    "id" TEXT NOT NULL,
    "inventoryId" TEXT NOT NULL,
    "periodDays" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LicenceExpiryAlert_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "LicenceExpiryAlert_inventoryId_fkey" FOREIGN KEY ("inventoryId") REFERENCES "LicenceInventory"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "LicenceExpiryAlert_inventoryId_periodDays_expiresAt_key" ON "LicenceExpiryAlert"("inventoryId", "periodDays", "expiresAt");

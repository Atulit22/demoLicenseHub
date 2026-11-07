-- The low-stock default in Business settings starts at 10, the value the inventory screens used before it became a setting, so nothing that
-- was flagged changes when this ships. Only the untouched seeded row is moved; a value an owner already chose is kept.
ALTER TABLE "BusinessSettings" ALTER COLUMN "lowStockThreshold" SET DEFAULT 10;
UPDATE "BusinessSettings" SET "lowStockThreshold" = 10 WHERE "id" = 'default' AND "lowStockThreshold" = 5 AND "legalName" IS NULL AND "address" IS NULL AND "supportEmail" IS NULL;

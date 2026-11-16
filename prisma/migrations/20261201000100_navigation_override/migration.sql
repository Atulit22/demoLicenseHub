-- Administrator-edited storefront menus (see model NavigationOverride). Additive only: one new table. No row = the built-in menus.
-- Rollback (manual): DROP TABLE "NavigationOverride"; the storefront then uses the built-in menus.

-- CreateTable
CREATE TABLE "NavigationOverride" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "config" JSONB NOT NULL,
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NavigationOverride_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "NavigationOverride_single_row" CHECK ("id" = 'default')
);

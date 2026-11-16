-- Uploaded product images, stored in PostgreSQL (see model MediaFile). Additive only: one new table; nothing existing is changed.
-- Order of deployment: run this BEFORE the application version that serves /media/<id>; an older version never touches the table.
-- Rollback (manual, after deploying the previous version): DROP TABLE "MediaFile"; images referenced as /media/<id> would then not load
-- (the storefront falls back to its artwork).

-- CreateTable
CREATE TABLE "MediaFile" (
    "id" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "byteSize" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "data" BYTEA NOT NULL,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MediaFile_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MediaFile_contentType_check" CHECK ("contentType" IN ('image/png', 'image/jpeg', 'image/webp')),
    CONSTRAINT "MediaFile_byteSize_check" CHECK ("byteSize" > 0 AND "byteSize" <= 2097152)
);

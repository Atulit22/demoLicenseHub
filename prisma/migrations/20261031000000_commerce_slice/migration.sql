-- Commerce slice: customer licence access history and a DB-backed rate limiter. ADDITIVE ONLY: two new tables,
-- nothing existing is altered, dropped or backfilled.
--
-- LicenceAccessLog: one row per deliberate licence reveal (and per refused attempt). The orderId / assignmentId are
-- COPIES, not foreign keys, so the history survives any later change, and a refused attempt for an id that does not
-- exist can still be recorded. It never holds a key, a ciphertext or a fingerprint.
-- RateLimitBucket: fixed-window counters, keyed by a hash (never a raw address, email or token).
--
-- Rollback (manual; loses the history and the counters only):
--   DROP TABLE "RateLimitBucket";
--   DROP TABLE "LicenceAccessLog";

-- CreateTable
CREATE TABLE "LicenceAccessLog" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "orderId" TEXT,
    "assignmentId" TEXT,
    "action" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LicenceAccessLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RateLimitBucket" (
    "key" TEXT NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "count" INTEGER NOT NULL,

    CONSTRAINT "RateLimitBucket_pkey" PRIMARY KEY ("key","windowStart")
);

-- CreateIndex
CREATE INDEX "LicenceAccessLog_customerId_createdAt_idx" ON "LicenceAccessLog"("customerId", "createdAt");

-- CreateIndex
CREATE INDEX "LicenceAccessLog_assignmentId_idx" ON "LicenceAccessLog"("assignmentId");

-- CreateIndex
CREATE INDEX "RateLimitBucket_windowStart_idx" ON "RateLimitBucket"("windowStart");

-- AddForeignKey
ALTER TABLE "LicenceAccessLog" ADD CONSTRAINT "LicenceAccessLog_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Only known actions, and a positive counter.
ALTER TABLE "LicenceAccessLog" ADD CONSTRAINT "LicenceAccessLog_action_check" CHECK ("action" IN ('reveal', 'reveal_denied'));
ALTER TABLE "RateLimitBucket" ADD CONSTRAINT "RateLimitBucket_count_check" CHECK ("count" > 0);

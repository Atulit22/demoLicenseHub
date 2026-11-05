-- Administrator lifecycle: two-step verification (TOTP + recovery codes), password reset, invitations and a
-- recognisable label on sessions. Additive only: three nullable columns on "AdminUser", one on "AuthSession", four new
-- tables. No existing row is changed and no data is written, so it applies cleanly to an empty database and to one that
-- already holds administrators (who simply have two-step verification off until they enrol).
--
-- Nothing secret is stored in clear: the TOTP secret is AES-GCM ciphertext; recovery codes, reset tokens, invitation
-- tokens and login-challenge tokens are stored only as SHA-256 hashes.
--
-- Rollback (manual; Prisma has no down migrations). Safe at any time, it only loses enrolments, pending invitations and tokens:
--   DROP TABLE "AdminInvitation", "AdminLoginChallenge", "AdminPasswordResetToken", "AdminRecoveryCode";
--   ALTER TABLE "AuthSession" DROP COLUMN "userAgent";
--   ALTER TABLE "AdminUser" DROP COLUMN "mfaSecretCiphertext", DROP COLUMN "mfaEnabledAt", DROP COLUMN "mfaLastStep";

-- AlterTable
ALTER TABLE "AdminUser" ADD COLUMN "mfaSecretCiphertext" TEXT,
ADD COLUMN "mfaEnabledAt" TIMESTAMP(3),
ADD COLUMN "mfaLastStep" INTEGER;

-- AlterTable
ALTER TABLE "AuthSession" ADD COLUMN "userAgent" TEXT;

-- CreateTable
CREATE TABLE "AdminRecoveryCode" (
    "id" TEXT NOT NULL,
    "adminId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdminRecoveryCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdminPasswordResetToken" (
    "id" TEXT NOT NULL,
    "adminId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdminPasswordResetToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdminLoginChallenge" (
    "id" TEXT NOT NULL,
    "adminId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdminLoginChallenge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdminInvitation" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "role" "AdminRole" NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "invitedById" TEXT NOT NULL,
    "invitedByEmail" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdminInvitation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AdminRecoveryCode_codeHash_key" ON "AdminRecoveryCode"("codeHash");
CREATE INDEX "AdminRecoveryCode_adminId_idx" ON "AdminRecoveryCode"("adminId");
CREATE UNIQUE INDEX "AdminPasswordResetToken_tokenHash_key" ON "AdminPasswordResetToken"("tokenHash");
CREATE INDEX "AdminPasswordResetToken_adminId_idx" ON "AdminPasswordResetToken"("adminId");
CREATE UNIQUE INDEX "AdminLoginChallenge_tokenHash_key" ON "AdminLoginChallenge"("tokenHash");
CREATE INDEX "AdminLoginChallenge_adminId_idx" ON "AdminLoginChallenge"("adminId");
CREATE INDEX "AdminLoginChallenge_expiresAt_idx" ON "AdminLoginChallenge"("expiresAt");
CREATE UNIQUE INDEX "AdminInvitation_tokenHash_key" ON "AdminInvitation"("tokenHash");
CREATE INDEX "AdminInvitation_email_idx" ON "AdminInvitation"("email");
CREATE INDEX "AdminInvitation_createdAt_id_idx" ON "AdminInvitation"("createdAt" DESC, "id");

-- AddForeignKey
ALTER TABLE "AdminRecoveryCode" ADD CONSTRAINT "AdminRecoveryCode_adminId_fkey" FOREIGN KEY ("adminId") REFERENCES "AdminUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AdminPasswordResetToken" ADD CONSTRAINT "AdminPasswordResetToken_adminId_fkey" FOREIGN KEY ("adminId") REFERENCES "AdminUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AdminLoginChallenge" ADD CONSTRAINT "AdminLoginChallenge_adminId_fkey" FOREIGN KEY ("adminId") REFERENCES "AdminUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Integrity: an invitation's address is stored in the same canonical form as an account's; a challenge cannot have a negative
-- attempt count; two-step verification is either fully off (no secret use) or on with a secret.
ALTER TABLE "AdminInvitation" ADD CONSTRAINT "AdminInvitation_email_lowercase" CHECK ("email" = lower("email"));
ALTER TABLE "AdminLoginChallenge" ADD CONSTRAINT "AdminLoginChallenge_attempts_nonneg" CHECK ("attempts" >= 0);
ALTER TABLE "AdminUser" ADD CONSTRAINT "AdminUser_mfa_has_secret" CHECK ("mfaEnabledAt" IS NULL OR "mfaSecretCiphertext" IS NOT NULL);

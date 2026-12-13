-- Multi-provider payments (Stripe and PayPal): the provider's id of the money movement itself (Stripe payment intent, PayPal capture),
-- recorded when a payment is paid, for reconciliation. Additive and nullable: no existing row is touched, nothing is backfilled.
-- Rollback (manual, after deploying the previous version): DROP INDEX "Payment_provider_providerTransactionId_idx"; ALTER TABLE "Payment" DROP COLUMN "providerTransactionId";
ALTER TABLE "Payment" ADD COLUMN "providerTransactionId" TEXT;
CREATE INDEX "Payment_provider_providerTransactionId_idx" ON "Payment"("provider", "providerTransactionId");

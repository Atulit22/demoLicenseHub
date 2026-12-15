// Pure helper for scripts/paypal-payee-check.ts: what a PayPal order says about its payee, compared with PAYPAL_MERCHANT_ID.
// Never returns or prints the merchant id itself, only whether it is present and whether it matches.

export type PayeeVerdict = { present: boolean; matches: boolean | null; hasEmailPayee: boolean };

export function payeeVerdict(order: unknown, configuredMerchantId: string | undefined): PayeeVerdict {
  const unit = (order as { purchase_units?: { payee?: { merchant_id?: unknown; email_address?: unknown } }[] } | null)?.purchase_units?.[0];
  const merchant = unit?.payee?.merchant_id;
  const present = typeof merchant === "string" && merchant.length > 0;
  return {
    present,
    matches: present && configuredMerchantId ? merchant === configuredMerchantId : null,
    hasEmailPayee: typeof unit?.payee?.email_address === "string",
  };
}

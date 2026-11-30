// The legal texts a customer must agree to at checkout, and the VERSION identifiers recorded on the order.
//
// TODO(legal, J2): these are PLACEHOLDERS. The real Terms of Sale, Privacy notice and withdrawal / digital-content notice must be supplied
// and approved by the business and its legal adviser; nothing here is legal advice or a claim about the customer's rights. When the real
// texts exist: put them on /terms etc., change the text below, and bump the version string (a new version means customers must agree
// again, and every order records exactly which version it was placed under).
//
// The server compares the versions a client submits with these constants (src/server/commerce/consent.ts), so an order can only be
// placed by agreeing to the CURRENT version, and a stale checkout page is refused rather than silently recorded.

export const LEGAL = {
  termsVersion: "placeholder-terms-v0",
  withdrawalVersion: "placeholder-withdrawal-v0",
  termsLabel: "I have read and accept the Terms of Sale.",
  // TODO(legal): replace with the approved withdrawal / digital-content wording for the markets sold into.
  withdrawalNotice: "[Placeholder: the right-of-withdrawal notice for digital licence keys has not been supplied yet.]",
  withdrawalLabel: "I acknowledge the withdrawal notice above.",
  /**
   * The full Terms of Sale shown on /terms (one paragraph per entry). Empty until the approved text is supplied: the page then says the
   * terms have not been published instead of showing invented wording.
   */
  termsOfSale: [] as readonly string[],
} as const;

/**
 * The Privacy notice (/privacy) and the Refund and withdrawal policy (/refunds), one paragraph per entry. Empty until the business and its
 * legal adviser supply approved wording; the pages then say so instead of showing invented text (audit B2/U1). They are separate from the
 * checkout consent above, so publishing them does not change what an order records.
 */
export const LEGAL_PAGES = {
  privacyVersion: "unpublished",
  privacyNotice: [] as readonly string[],
  refundVersion: "unpublished",
  refundPolicy: [] as readonly string[],
} as const;

/** True once approved privacy wording has been supplied. */
export const privacyPublished = (): boolean => LEGAL_PAGES.privacyNotice.length > 0;
/** True once approved refund / withdrawal wording has been supplied. */
export const refundsPublished = (): boolean => LEGAL_PAGES.refundPolicy.length > 0;

/** False while the texts above are still the placeholders (their versions say so). */
export const legalTextsApproved = (): boolean => !LEGAL.termsVersion.startsWith("placeholder") && !LEGAL.withdrawalVersion.startsWith("placeholder") && LEGAL.termsOfSale.length > 0;

export interface CheckoutConsent {
  termsVersion: string;
  withdrawalVersion: string;
}

/** The consent a checkout page submits when the customer has ticked both boxes. */
export const currentConsent = (): CheckoutConsent => ({ termsVersion: LEGAL.termsVersion, withdrawalVersion: LEGAL.withdrawalVersion });

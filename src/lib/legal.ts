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
} as const;

export interface CheckoutConsent {
  termsVersion: string;
  withdrawalVersion: string;
}

/** The consent a checkout page submits when the customer has ticked both boxes. */
export const currentConsent = (): CheckoutConsent => ({ termsVersion: LEGAL.termsVersion, withdrawalVersion: LEGAL.withdrawalVersion });

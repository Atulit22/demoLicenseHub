// The seller's public identity, shared by the storefront footer (src/lib/seller.ts) and transactional emails (repositories/emailOutbox.ts).
// Pure: no database, no Next.js. Values come from Admin > Settings (BusinessSettings); an empty field falls back to src/lib/site.ts
// `company`, and is left out when neither is set. Nothing is invented.

import { site } from "./site";

export interface SellerDetails {
  legalName: string | null;
  tradingName: string | null;
  address: string | null;
  registrationNo: string | null;
  vatId: string | null;
  supportEmail: string | null;
  supportPhone: string | null;
}

/** Only the public fields; internal settings (invoice numbering, stock thresholds) are never copied. */
export function publicSellerDetails(s: Partial<SellerDetails> | null): SellerDetails {
  const pick = (v: string | null | undefined, fallback: string | null) => (v && v.trim()) || fallback;
  return {
    legalName: pick(s?.legalName, site.company.legalName),
    tradingName: pick(s?.tradingName, null),
    address: pick(s?.address, site.company.address),
    registrationNo: pick(s?.registrationNo, null),
    vatId: pick(s?.vatId, site.company.vatId),
    supportEmail: pick(s?.supportEmail, site.company.supportEmail),
    supportPhone: pick(s?.supportPhone, null),
  };
}

/** The lines of a seller block (legal name, one-line address, registration, VAT, support contact), omitting unset fields. */
export function sellerLines(s: SellerDetails, opts: { contact: boolean }): string[] {
  return [
    s.legalName,
    s.address ? s.address.replace(/\s*\r?\n\s*/g, ", ") : null,
    s.registrationNo ? `Registration no. ${s.registrationNo}` : null,
    s.vatId ? `VAT ID ${s.vatId}` : null,
    opts.contact && s.supportEmail ? `Support: ${s.supportEmail}` : null,
    opts.contact && s.supportPhone ? `Phone: ${s.supportPhone}` : null,
  ].filter((x): x is string => Boolean(x));
}

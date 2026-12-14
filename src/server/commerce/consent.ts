// Checkout consent, server side: the submitted versions must be the CURRENT ones (src/lib/legal.ts), and the customer's network
// address is stored only as a keyed hash (HMAC under a key derived from ENCRYPTION_KEY), so the order proves "this was agreed from
// this connection" to whoever holds the key without keeping an address in the clear.

import { createHmac, hkdfSync } from "node:crypto";
import { LEGAL } from "../../lib/legal";
import { fail, isRecord, ok, type Result } from "./validation";

export interface ConsentInput {
  termsVersion: string;
  withdrawalVersion: string;
}

/** Strict parse of the `consent` object of POST /api/orders. A missing or outdated acknowledgement is refused with a specific message. */
export function parseConsent(raw: unknown): Result<ConsentInput> {
  if (!isRecord(raw)) return fail("consent: the terms and the withdrawal notice must both be accepted");
  const errors: string[] = [];
  for (const k of Object.keys(raw)) if (k !== "termsVersion" && k !== "withdrawalVersion") errors.push(`consent: ${k} is not allowed`);
  if (raw.termsVersion !== LEGAL.termsVersion) errors.push("consent: the Terms of Sale must be accepted (reload the page if they were updated)");
  if (raw.withdrawalVersion !== LEGAL.withdrawalVersion) errors.push("consent: the withdrawal notice must be acknowledged (reload the page if it was updated)");
  return errors.length ? fail(...errors) : ok({ termsVersion: raw.termsVersion as string, withdrawalVersion: raw.withdrawalVersion as string });
}

/** HMAC of the client address under a purpose-bound key. With no key (commerce is off anyway) there is nothing to record. */
export function consentIpHash(address: string, masterKey: Buffer | null): string | null {
  if (!masterKey || !address) return null;
  const key = Buffer.from(hkdfSync("sha256", masterKey, Buffer.alloc(0), "licensehub/consent-ip/v1", 32));
  return createHmac("sha256", key).update(address).digest("hex");
}

export const CUSTOMER_NOTE_MAX = 1000;

/**
 * The checkout phone number: optional for the API (an order without one is still valid; the team notification says "(not given)"), required by the
 * checkout form. Digits with an optional leading +, spaces, dashes, dots and brackets; 6 to 20 digits. Plain text only (it goes into an email).
 */
export function parseCustomerPhone(raw: unknown, errors: string[]): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") { errors.push("customerPhone must be text"); return null; }
  const v = raw.trim();
  if (v === "") return null;
  const digits = v.replace(/\D/g, "");
  if (v.length > 30 || !/^\+?[0-9 ()\-.]+$/.test(v) || digits.length < 6 || digits.length > 20) { errors.push("customerPhone must be a phone number (6 to 20 digits, optionally starting with +)"); return null; }
  return v;
}

/**
 * The optional checkout note ("requirements or notes for this order"). Plain text only: control characters are refused (they could forge lines in
 * the team's notification email), it is trimmed, and an empty note is the same as none. It is shown only to staff.
 */
export function parseCustomerNote(raw: unknown, errors: string[]): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") { errors.push("customerNote must be text"); return null; }
  const v = raw.trim();
  if (v.length > CUSTOMER_NOTE_MAX) { errors.push(`customerNote must be at most ${CUSTOMER_NOTE_MAX} characters`); return null; }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v)) { errors.push("customerNote contains characters that are not allowed"); return null; }
  return v === "" ? null : v;
}

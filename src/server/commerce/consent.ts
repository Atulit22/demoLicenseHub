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

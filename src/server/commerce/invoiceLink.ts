// A secure link to an order's invoice PDF for the customer's confirmation email: signed, expiring, no login needed.
//
// The link carries the order id, an expiry and an HMAC-SHA256 over both, keyed from ENCRYPTION_KEY (domain-separated, so the key is never
// used raw). Nothing in it can be changed without invalidating it, it grants only "download this order's invoice PDF" (never a licence, never
// the order page), and an invoice exists only for a PAID order, so the link of an unpaid order serves nothing. The server also rate-limits it.

import { createHmac } from "node:crypto";
import { safeEqual } from "./security";

/** A year: long enough for the customer's accounting, short enough that an old email stops being a standing credential. */
export const INVOICE_LINK_TTL_MS = 365 * 24 * 3_600_000;

const ORDER_ID_RE = /^[A-Za-z0-9-]{10,64}$/; // order ids are UUIDs

const subkey = (key: Buffer): Buffer => createHmac("sha256", key).update("tresbizz:invoice-link:v1").digest();
const mac = (key: Buffer, orderId: string, exp: number): string => createHmac("sha256", subkey(key)).update(`${orderId}|${exp}`).digest("base64url");

/** The 32-byte key from ENCRYPTION_KEY (base64), or null when it is missing or the wrong size: then no link is made and the email falls back to the account page. */
export function invoiceLinkKey(env: Readonly<Record<string, string | undefined>> = process.env): Buffer | null {
  const raw = env.ENCRYPTION_KEY?.trim();
  if (!raw) return null;
  const key = Buffer.from(raw, "base64");
  return key.length === 32 ? key : null;
}

export function signInvoiceToken(orderId: string, now: Date, key: Buffer): string {
  const exp = Math.floor((now.getTime() + INVOICE_LINK_TTL_MS) / 1000);
  return `${orderId}.${exp}.${mac(key, orderId, exp)}`;
}

/** The order id a valid, unexpired token names, or null (malformed, tampered, expired). Constant-time comparison. */
export function verifyInvoiceToken(token: unknown, now: Date, key: Buffer): string | null {
  if (typeof token !== "string" || token.length > 200) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [orderId, expRaw, sig] = parts;
  if (!ORDER_ID_RE.test(orderId) || !/^\d{9,12}$/.test(expRaw)) return null;
  const exp = Number(expRaw);
  if (!safeEqual(sig, mac(key, orderId, exp))) return null;
  return exp * 1000 > now.getTime() ? orderId : null;
}

/** The absolute link for the email, or null when there is no site address or no key. */
export function invoiceLinkUrl(siteUrl: string | null, orderId: string, now: Date, key: Buffer | null): string | null {
  if (!siteUrl || !key) return null;
  return `${siteUrl.replace(/\/+$/, "")}/api/invoices/${signInvoiceToken(orderId, now, key)}`;
}

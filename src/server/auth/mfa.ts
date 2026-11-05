// Two-step verification primitives for administrators. Server-only.
//
//   TOTP (RFC 6238)   done by the `otpauth` library, not by hand: 6 digits, 30 s step, SHA-1 (what every authenticator app
//                     supports), one step of clock drift either side. The step that was accepted is returned so the caller can
//                     store it and refuse a replay of the same code.
//   secret at rest    AES-256-GCM (commerce/security.ts) under a key DERIVED from ENCRYPTION_KEY with HKDF and a purpose label,
//                     so this use of the master key is cryptographically separate from the licence-key and fingerprint uses.
//   recovery codes    80 random bits each, shown once, stored only as SHA-256. At that entropy an unsalted hash cannot be
//                     searched, and a code is single-use and rate limited.
//   QR code           drawn by the `qrcode` library as SVG and returned as a data: URI, so no script and no markup is injected.

import { createHash, hkdfSync } from "node:crypto";
import * as OTPAuth from "otpauth";
import QRCode from "qrcode";
import { decryptSecret, encryptSecret } from "../commerce/security";

export const MFA_ISSUER = "LicenseHub";
export const TOTP_PERIOD_S = 30;
const TOTP_WINDOW = 1;
export const RECOVERY_CODE_COUNT = 10;

/** A purpose-bound key: the master key itself never encrypts an MFA secret. */
export function mfaKey(master: Buffer): Buffer {
  return Buffer.from(hkdfSync("sha256", master, Buffer.alloc(0), "licensehub/admin-mfa/v1", 32));
}

export const newTotpSecret = (): string => new OTPAuth.Secret({ size: 20 }).base32;

export const sealSecret = (base32: string, master: Buffer): string => encryptSecret(base32, mfaKey(master));
/** Throws when the ciphertext is damaged or the key is not the one it was sealed with. */
export const openSecret = (ciphertext: string, master: Buffer): string => decryptSecret(ciphertext, mfaKey(master));

const totpFor = (base32: string, account: string) => new OTPAuth.TOTP({ issuer: MFA_ISSUER, label: account, algorithm: "SHA1", digits: 6, period: TOTP_PERIOD_S, secret: OTPAuth.Secret.fromBase32(base32) });

/** The otpauth:// URI an authenticator app understands. It contains the secret: show it only to the signed-in owner. */
export const otpauthUri = (base32: string, account: string): string => totpFor(base32, account).toString();

export async function qrDataUri(uri: string): Promise<string> {
  const svg = await QRCode.toString(uri, { type: "svg", margin: 2, errorCorrectionLevel: "M" });
  return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
}

/** Six digits, with the spaces authenticator apps display stripped. null when it cannot be a code. */
export function normaliseTotp(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const digits = input.replace(/[\s-]/g, "");
  return /^\d{6}$/.test(digits) ? digits : null;
}

/** The time-step a valid code belongs to (current ±1), or null. Does not know about replay: the caller stores the step. */
export function verifyTotp(base32: string, code: unknown, now: Date): number | null {
  const token = normaliseTotp(code);
  if (!token) return null;
  const delta = totpFor(base32, "check").validate({ token, timestamp: now.getTime(), window: TOTP_WINDOW });
  return delta === null ? null : Math.floor(now.getTime() / 1000 / TOTP_PERIOD_S) + delta;
}

/** The code an authenticator would show right now. For tests and diagnostics. */
export const currentTotp = (base32: string, now: Date, offsetSteps = 0): string => totpFor(base32, "t").generate({ timestamp: now.getTime() + offsetSteps * TOTP_PERIOD_S * 1000 });

// ---------- recovery codes ----------

/** `xxxx-xxxx-xxxx-xxxx` (16 base32 characters = 80 bits). */
export function newRecoveryCode(): string {
  const raw = new OTPAuth.Secret({ size: 10 }).base32.toLowerCase();
  return raw.match(/.{4}/g)!.join("-");
}

/** One canonical spelling, so a code typed with spaces, capitals or without dashes still matches. null when it cannot be a code. */
export function normaliseRecoveryCode(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const raw = input.replace(/[\s-]/g, "").toLowerCase();
  return /^[a-z2-7]{16}$/.test(raw) ? raw : null;
}

export const hashRecoveryCode = (normalised: string): string => createHash("sha256").update(`licensehub-admin-recovery\u0000${normalised}`).digest("hex");

export function newRecoveryCodes(count = RECOVERY_CODE_COUNT): { codes: string[]; hashes: string[] } {
  const codes = Array.from({ length: count }, newRecoveryCode);
  return { codes, hashes: codes.map((c) => hashRecoveryCode(normaliseRecoveryCode(c)!)) };
}

// Cryptographic helpers built on node:crypto only (no extra dependency). Server-only.
//
//   passwords       scrypt with a per-password salt. This is the only form in which a password may ever be stored.
//   session tokens  only a SHA-256 hash is stored, never the token.
//   licence keys    AES-256-GCM with ENCRYPTION_KEY; duplicates are detected through a keyed HMAC fingerprint.

import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";

// ---------- passwords ----------

// OWASP's scrypt guidance lists N=2^15, r=8, p=3 (about 32 MiB per hash) as an equivalent of its 2^17/8/1 minimum.
// The parameters are written into every stored hash, so they can be raised later: old hashes keep verifying
// with the parameters they were made with, and `passwordNeedsRehash` says when to upgrade one after a login.
const SCRYPT = { N: 32768, r: 8, p: 3, keylen: 64 } as const;
const SCRYPT_MAXMEM = 128 * 1024 * 1024;
const scryptAsync = (password: string, salt: Buffer, N: number, r: number, p: number, keylen: number): Promise<Buffer> =>
  new Promise((resolve, reject) => scrypt(password, salt, keylen, { N, r, p, maxmem: SCRYPT_MAXMEM }, (e, key) => (e ? reject(e) : resolve(key))));

export async function hashPassword(password: string): Promise<string> {
  if (typeof password !== "string" || password.length < 12 || password.length > 256) throw new RangeError("password must be 12 to 256 characters");
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, SCRYPT.N, SCRYPT.r, SCRYPT.p, SCRYPT.keylen);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64")}$${key.toString("base64")}`;
}

/** Parses a stored hash; null for anything that is not a well-formed scrypt hash with sane cost parameters. */
function parseStored(stored: string) {
  const [scheme, n, r, p, salt, hash] = typeof stored === "string" ? stored.split("$") : [];
  const N = Number(n);
  const R = Number(r);
  const P = Number(p);
  const sane = Number.isInteger(N) && N >= 2 ** 13 && N <= 2 ** 17 && (N & (N - 1)) === 0 && Number.isInteger(R) && R >= 1 && R <= 16 && Number.isInteger(P) && P >= 1 && P <= 16;
  if (scheme !== "scrypt" || !sane || !salt || !hash) return null;
  return { N, r: R, p: P, salt: Buffer.from(salt, "base64"), hash: Buffer.from(hash, "base64") };
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parsed = parseStored(stored);
  if (!parsed || typeof password !== "string") return false;
  const actual = await scryptAsync(password, parsed.salt, parsed.N, parsed.r, parsed.p, parsed.hash.length);
  return parsed.hash.length === actual.length && timingSafeEqual(parsed.hash, actual);
}

/** True when a stored hash was made with weaker parameters than today's (or is not a hash we understand). */
export function passwordNeedsRehash(stored: string): boolean {
  const parsed = parseStored(stored);
  return !parsed || parsed.N !== SCRYPT.N || parsed.r !== SCRYPT.r || parsed.p !== SCRYPT.p;
}

// ---------- tokens ----------

/** A new random token and the hash to store. Hand the token to the client once; keep only the hash. */
export function newSessionToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashToken(token) };
}
export const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

// ---------- licence keys at rest ----------

function assertKey(key: Buffer): void {
  if (key.length !== 32) throw new RangeError("encryption key must be 32 bytes");
}

/** `v1.<iv>.<tag>.<ciphertext>`, all base64url. A fresh random IV per message. */
export function encryptSecret(plaintext: string, key: Buffer): string {
  assertKey(key);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), data.toString("base64url")].join(".");
}

export function decryptSecret(payload: string, key: Buffer): string {
  assertKey(key);
  const [version, iv, tag, data] = payload.split(".");
  if (version !== "v1" || !iv || !tag || !data) throw new Error("unsupported ciphertext");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
}

/** Keyed fingerprint for duplicate detection. Not reversible, and useless without the key. */
export function fingerprintSecret(plaintext: string, key: Buffer): string {
  assertKey(key);
  return createHmac("sha256", key).update("licence-key-fingerprint:v1\0").update(plaintext.normalize("NFKC").trim()).digest("hex");
}

/** Masks a key for logs and support screens: never the whole value. */
export const maskSecret = (s: string): string => (s.length <= 8 ? "****" : `${s.slice(0, 2)}****${s.slice(-2)}`);

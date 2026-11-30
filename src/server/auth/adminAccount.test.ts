// Unit tests (no database) for the pieces of the administrator lifecycle that are pure: TOTP, secret sealing, recovery codes, the
// session label, the configuration switch for mandatory two-step verification, and log redaction. The behaviour that needs a database
// (challenges, tokens, invitations, sessions) is in services/adminLifecycle.integration.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { decryptSecret } from "../commerce/security";
import { loadConfig } from "../commerce/config";
import { DEFAULT_LIMITS } from "../rateLimit";
import { redact, setLogSink } from "../logger";
import { MemoryEmailSender, unconfiguredSender, type EmailSender } from "./email";
import { currentTotp, hashRecoveryCode, mfaKey, newRecoveryCode, newRecoveryCodes, newTotpSecret, normaliseRecoveryCode, normaliseTotp, openSecret, otpauthUri, qrDataUri, sealSecret, verifyTotp } from "./mfa";
import { describeUserAgent } from "./session";

const MASTER = Buffer.alloc(32, 9);
const T = new Date("2030-01-15T10:00:10.000Z");
const stepOf = (d: Date) => Math.floor(d.getTime() / 30_000);

// ---------- TOTP ----------

test("a TOTP code from the authenticator verifies, and reports the time-step it belongs to", () => {
  const secret = newTotpSecret();
  assert.match(secret, /^[A-Z2-7]{32}$/); // 160 bits, base32
  assert.equal(verifyTotp(secret, currentTotp(secret, T), T), stepOf(T));
});

test("a code from the previous or next 30 s step is accepted (clock drift), anything further away is not", () => {
  const secret = newTotpSecret();
  assert.equal(verifyTotp(secret, currentTotp(secret, T, -1), T), stepOf(T) - 1);
  assert.equal(verifyTotp(secret, currentTotp(secret, T, 1), T), stepOf(T) + 1);
  assert.equal(verifyTotp(secret, currentTotp(secret, T, -2), T), null);
  assert.equal(verifyTotp(secret, currentTotp(secret, T, 2), T), null);
});

test("a code for a different secret, a malformed code and a non-string are all refused", () => {
  const secret = newTotpSecret();
  const other = newTotpSecret();
  assert.equal(verifyTotp(secret, currentTotp(other, T), T), null);
  for (const bad of ["", "12345", "1234567", "abcdef", "12 34", null, undefined, 123456, {}, ["123456"]]) assert.equal(verifyTotp(secret, bad, T), null, String(bad));
});

test("spaces and a dash, as authenticator apps display a code, are tolerated", () => {
  assert.equal(normaliseTotp("123 456"), "123456");
  assert.equal(normaliseTotp("123-456"), "123456");
  assert.equal(normaliseTotp("12345a"), null);
});

test("the otpauth URI names the issuer and account and is a valid time-based setup, and the QR is an inert SVG data: URI", async () => {
  const secret = newTotpSecret();
  const uri = otpauthUri(secret, "boss@example.test");
  assert.match(uri, /^otpauth:\/\/totp\/Tresbizz:boss%40example\.test\?/);
  assert.match(uri, new RegExp(`secret=${secret}`));
  assert.match(uri, /issuer=Tresbizz/);
  assert.match(uri, /digits=6/);
  assert.match(uri, /period=30/);
  const qr = await qrDataUri(uri);
  assert.match(qr, /^data:image\/svg\+xml;base64,/);
  const svg = Buffer.from(qr.split(",")[1], "base64").toString("utf8");
  assert.equal(/<script|onload|onerror/i.test(svg), false);
});

// ---------- the secret at rest ----------

test("the TOTP secret is stored as AES-GCM ciphertext that opens only with the derived key", () => {
  const secret = newTotpSecret();
  const sealed = sealSecret(secret, MASTER);
  assert.match(sealed, /^v1\./);
  assert.equal(sealed.includes(secret), false);
  assert.equal(openSecret(sealed, MASTER), secret);
  assert.notEqual(sealSecret(secret, MASTER), sealed, "a fresh IV every time");
  assert.throws(() => openSecret(sealed, Buffer.alloc(32, 1)));
  assert.throws(() => openSecret(`${sealed}x`, MASTER));
});

test("the master key itself never encrypts an MFA secret: the key is derived, per purpose, and differs from the master", () => {
  const derived = mfaKey(MASTER);
  assert.equal(derived.length, 32);
  assert.notDeepEqual(derived, MASTER);
  assert.deepEqual(mfaKey(MASTER), derived, "deterministic");
  assert.notDeepEqual(mfaKey(Buffer.alloc(32, 10)), derived);
  assert.throws(() => decryptSecret(sealSecret("JBSWY3DPEHPK3PXP", MASTER), MASTER), "licence-key decryption with the raw master key cannot open an MFA secret");
});

// ---------- recovery codes ----------

test("recovery codes are 80 random bits, easy to type, unique, and hashed before storage", () => {
  assert.match(newRecoveryCode(), /^[a-z2-7]{4}(-[a-z2-7]{4}){3}$/);
  const { codes, hashes } = newRecoveryCodes();
  assert.equal(codes.length, 10);
  assert.equal(new Set(codes).size, 10);
  assert.equal(new Set(hashes).size, 10);
  for (const [i, c] of codes.entries()) {
    assert.match(hashes[i], /^[0-9a-f]{64}$/);
    assert.equal(hashes[i].includes(c.replace(/-/g, "")), false);
    assert.equal(hashRecoveryCode(normaliseRecoveryCode(c)!), hashes[i]);
  }
});

test("a recovery code typed with capitals, spaces or no dashes is the same code; anything else is not a code", () => {
  const code = "abcd-efgh-ij23-4567";
  const want = normaliseRecoveryCode(code);
  assert.equal(normaliseRecoveryCode("ABCD EFGH IJ23 4567"), want);
  assert.equal(normaliseRecoveryCode("abcdefghij234567"), want);
  for (const bad of ["", "abcd-efgh", "abcd-efgh-ij23-4568x", "abcd-efgh-ij23-4501", null, 5]) assert.equal(normaliseRecoveryCode(bad), null, String(bad)); // 0 and 1 are not in the alphabet
});

// ---------- session label ----------

test("the session label is coarse, human and contains nothing but letters and spaces", () => {
  assert.equal(describeUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"), "Chrome on Windows");
  assert.equal(describeUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36 Edg/130.0"), "Edge on Windows");
  assert.equal(describeUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15"), "Safari on macOS");
  assert.equal(describeUserAgent("Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0"), "Firefox on Linux");
  assert.equal(describeUserAgent(null), "Unknown browser");
  assert.equal(describeUserAgent("<script>alert(1)</script>"), "Unknown browser");
  assert.match(describeUserAgent("curl/8.0 Linux ".repeat(100)), /^[A-Za-z ]+$/);
});

// ---------- configuration ----------

test("two-step verification: ALWAYS required in production (ADMIN_MFA_REQUIRED=false is refused and logged once), switchable elsewhere", () => {
  const lines: Record<string, unknown>[] = [];
  const restore = setLogSink((l) => void lines.push(JSON.parse(l) as Record<string, unknown>));
  const refusals = () => lines.filter((l) => l.event === "config.admin_mfa_override_ignored");
  try {
    // while `next build` prerenders nobody is served: flagged on the config, but nothing is logged
    assert.equal(loadConfig({ NODE_ENV: "production", ADMIN_MFA_REQUIRED: "false", NEXT_PHASE: "phase-production-build" }).adminMfaOverrideIgnored, true);
    assert.equal(refusals().length, 0);
    // production fails closed, whatever the variable says
    for (const value of [undefined, "", "true", "false", "FALSE", "0", "no", "off", "nonsense"]) {
      const c = loadConfig({ NODE_ENV: "production", ...(value === undefined ? {} : { ADMIN_MFA_REQUIRED: value }) });
      assert.equal(c.adminMfaRequired, true, `production with ADMIN_MFA_REQUIRED=${JSON.stringify(value)}`);
      assert.equal(c.adminMfaOverrideIgnored, value === "false", `flag for ${JSON.stringify(value)}`);
    }
    assert.equal(refusals().length, 1, "the refusal is logged once per process, not on every request");
    assert.equal(/ADMIN_MFA_REQUIRED/.test(JSON.stringify(refusals()[0])), true);
    // non-production keeps its workflows: off by default and with "false", on with "true"
    for (const env of ["development", "test", undefined]) {
      const base = env === undefined ? {} : { NODE_ENV: env };
      assert.equal(loadConfig({ ...base }).adminMfaRequired, false, `${env}: unset`);
      assert.equal(loadConfig({ ...base, ADMIN_MFA_REQUIRED: "false" }).adminMfaRequired, false, `${env}: false`);
      assert.equal(loadConfig({ ...base, ADMIN_MFA_REQUIRED: "true" }).adminMfaRequired, true, `${env}: true`);
      assert.equal(loadConfig({ ...base, ADMIN_MFA_REQUIRED: "nonsense" }).adminMfaRequired, false, `${env}: an unreadable value is not "true"`);
      assert.equal(loadConfig({ ...base, ADMIN_MFA_REQUIRED: "false" }).adminMfaOverrideIgnored, false, `${env}: honoured, so nothing was ignored`);
    }
    assert.equal(refusals().length, 1, "outside production nothing more is logged");
  } finally {
    restore();
  }
});

test("administrator sign-in, second step, reset and security actions each have their own rate limit, tighter than a customer's sign-in", () => {
  for (const name of ["adminLogin", "adminAccount", "adminMfa", "adminReset", "adminSecurity"] as const) assert.ok(DEFAULT_LIMITS[name].limit >= 1, name);
  assert.ok(DEFAULT_LIMITS.adminAccount.limit <= DEFAULT_LIMITS.login.limit);
  assert.ok(DEFAULT_LIMITS.adminReset.windowSec >= 3600);
});

// ---------- logging ----------

test("a TOTP code, a challenge and a recovery code are redacted by key name wherever they appear in a log line", () => {
  const out = redact({ totp: "123456", challenge: "abc", recoveryCode: "aaaa-bbbb", nested: { totpCode: "1", mfaEnabledAt: "2030-01-01", codesRemaining: 3 } }) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.deepEqual([out.totp, out.challenge, out.recoveryCode, out.nested.totpCode], Array(4).fill("[redacted]"));
  assert.equal(out.nested.mfaEnabledAt, "2030-01-01");
  assert.equal(out.nested.codesRemaining, 3);
});

// ---------- email boundary ----------

test("the unconfigured sender says it does not deliver, and the memory sender records administrator messages", async () => {
  assert.equal(unconfiguredSender.delivers, false);
  const mail = new MemoryEmailSender();
  assert.notEqual((mail as EmailSender).delivers, false);
  await mail.sendAdminPasswordResetEmail({ to: "a@b.cd", name: "A", token: "t1", expiresAt: new Date(0) });
  await mail.sendAdminInvitationEmail({ to: "c@d.ef", name: "C", token: "t2", expiresAt: new Date(0), invitedBy: "boss@example.test", role: "admin" });
  assert.deepEqual(mail.sent.map((m) => m.kind), ["admin_password_reset", "admin_invitation"]);
  assert.equal(mail.last("admin_invitation")?.role, "admin");
});

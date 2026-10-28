// Input policy for accounts: email normalisation and the password rules. Pure functions, no I/O.
//
// Email: one canonical form everywhere (registration, login, reset, admin). Trimmed and lower-cased, nothing
// more: "User@Example.com" and "user@example.com" are the same account, while dots and "+tags" are NOT
// rewritten, because that is provider-specific behaviour we cannot assume. The database enforces the same form
// (CHECK "email" = lower("email")).
//
// Password (NIST SP 800-63B style: length over composition):
//   - 12 to 128 characters; spaces and any Unicode are allowed (a passphrase is the intended case)
//   - no forced mix of upper/lower/digit/symbol
//   - rejected: control characters, a single repeated character, a short list of the most common long
//     passwords, and the account's own email or name
//   Not done yet (listed in docs/AUTHENTICATION.md): a breached-password lookup.

import { fail, ok, parseEmail, type Result } from "../commerce/validation";

export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;

/** The shared email check, minus characters that are only legal in quoted local parts we do not support. */
export function normalizeEmail(v: unknown): Result<string> {
  const email = parseEmail(v);
  return email.ok && /[<>"\\(),:;`[\]]/.test(email.value) ? fail("email is not valid") : email;
}

const COMMON = new Set([
  "password1234", "password12345", "123456789012", "1234567890123", "qwertyuiopas", "qwerty123456", "letmein12345", "iloveyou1234",
  "administrator", "welcome12345", "changeme1234", "passwordpassword", "abcdefghijkl", "1q2w3e4r5t6y",
]);

export function validatePassword(password: unknown, context: { email?: string; name?: string | null } = {}): Result<string> {
  if (typeof password !== "string") return fail("password is required");
  const length = [...password].length;
  const errors: string[] = [];
  if (length < PASSWORD_MIN) errors.push(`password must be at least ${PASSWORD_MIN} characters`);
  if (length > PASSWORD_MAX) errors.push(`password must be at most ${PASSWORD_MAX} characters`);
  if (/[\u0000-\u001f\u007f]/.test(password)) errors.push("password must not contain control characters");
  if (!errors.length) {
    const lower = password.normalize("NFKC").toLowerCase().trim();
    if (new Set([...lower]).size === 1) errors.push("password is too repetitive");
    else if (COMMON.has(lower)) errors.push("password is too common");
    else if (context.email && lower === context.email.toLowerCase()) errors.push("password must not be your email address");
    else if (context.name && context.name.trim().length >= PASSWORD_MIN && lower === context.name.trim().toLowerCase()) errors.push("password must not be your name");
  }
  return errors.length ? fail(...errors) : ok(password);
}

/** A display name: 1 to 100 characters, no control characters or angle brackets. */
export function validateName(v: unknown): Result<string> {
  if (typeof v !== "string") return fail("name is required");
  const name = v.normalize("NFC").trim().replace(/\s+/g, " ");
  if (!name || [...name].length > 100) return fail("name must be 1 to 100 characters");
  if (/[\u0000-\u001f\u007f<>]/.test(name)) return fail("name contains characters that are not allowed");
  return ok(name);
}

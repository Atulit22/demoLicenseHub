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
//   Common-password patterns are refused offline (isCommonPassword). Not done: an online breached-password lookup (needs a third party; B11).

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

// Offline stand-in for a breached-password lookup (decision B11: nothing about a password, not even a hash prefix, leaves the server). It catches
// the passwords that fill every breach list at this length: a well-known word with digits or symbols appended ("Password123456!"), a long run
// along the keyboard or alphabet, and a repeated short pattern ("abcabcabcabc").
const COMMON_BASES = new Set([
  "password", "passw0rd", "p@ssword", "p@ssw0rd", "qwerty", "qwertyuiop", "letmein", "welcome", "iloveyou", "administrator", "admin", "changeme", "football",
  "baseball", "monkey", "dragon", "master", "sunshine", "princess", "trustno1", "superman", "batman", "starwars", "whatever", "freedom", "shadow", "michael",
  "jennifer", "charlie", "abc123", "login", "secret", "default", "access", "hello", "hunter", "computer", "internet", "windows", "licensehub", "tresbizz",
]);
const RUNS = ["qwertyuiopasdfghjklzxcvbnm", "qwertzuiopasdfghjklyxcvbnm", "azertyuiopqsdfghjklmwxcvbn", "abcdefghijklmnopqrstuvwxyz", "01234567890123456789", "1q2w3e4r5t6y7u8i9o0p"];

function isCommonPassword(lower: string): boolean {
  if (COMMON.has(lower)) return true;
  const base = lower.replace(/[\d!@#$%^&*._\-+=? ]+$/u, "");
  if (base !== lower && COMMON_BASES.has(base)) return true;
  if (COMMON_BASES.has(lower)) return true;
  const compact = lower.replace(/\s+/g, "");
  if (RUNS.some((r) => r.includes(compact) || [...r].reverse().join("").includes(compact))) return true;
  // a short unit repeated to fill the password ("abcabcabcabc", "1212121212121")
  for (let n = 3; n <= 4; n++) if (compact.length >= n * 3 && new Set(compact.slice(0, n)).size >= 3 &&compact.split(compact.slice(0, n)).join("") === compact.slice(0, compact.length % n)) return true;
  return false;
}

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
    else if (isCommonPassword(lower)) errors.push("password is too common");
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

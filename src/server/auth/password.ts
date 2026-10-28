// Password hashing for accounts, on top of the scrypt primitives in commerce/security.ts. Passwords are
// NFKC-normalised first, so the same visible passphrase typed on different keyboards verifies. Nothing here
// logs, returns or stores a plaintext password.

import { hashPassword, passwordNeedsRehash, verifyPassword } from "../commerce/security";

const prep = (p: string) => p.normalize("NFKC");

export const hashNewPassword = (password: string): Promise<string> => hashPassword(prep(password));

let dummy: Promise<string> | null = null;
const dummyHash = () => (dummy ??= hashPassword("dummy-password-for-timing"));

/**
 * Checks a password against a stored hash. When the account does not exist (`stored` is null) it still does
 * the same amount of work against a throw-away hash, so response time does not reveal which emails have accounts.
 */
export async function checkPassword(password: unknown, stored: string | null | undefined): Promise<{ ok: boolean; needsRehash: boolean }> {
  if (typeof password !== "string" || password.length > 1024 || !stored) {
    await verifyPassword(typeof password === "string" ? prep(password.slice(0, 1024)) : "x", await dummyHash());
    return { ok: false, needsRehash: false };
  }
  const ok = await verifyPassword(prep(password), stored);
  return { ok, needsRehash: ok && passwordNeedsRehash(stored) };
}

// The expiring-stock warning window (rule D-10). Pure functions, no I/O. An expiry date is ONLY ever one a person recorded with the supplier's
// confirmation (LicenceInventory.expiresAt); nothing here calculates, estimates or defaults a date: a key with no recorded expiry is "none".

export const DEFAULT_EXPIRY_WARNING_DAYS = 30;
export const MIN_EXPIRY_WARNING_DAYS = 1;
export const MAX_EXPIRY_WARNING_DAYS = 365;
const DAY_MS = 86_400_000;

export const isValidWarningDays = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= MIN_EXPIRY_WARNING_DAYS && n <= MAX_EXPIRY_WARNING_DAYS;

/** The latest expiry instant that counts as "approaching": now plus the warning period. */
export const expiryCutoff = (now: Date, warningDays: number): Date => new Date(now.getTime() + warningDays * DAY_MS);

export type ExpiryState = "none" | "expired" | "expiring" | "later";

/** `expired`: the recorded instant has passed (the instant itself counts as passed). `expiring`: within the warning period (the cutoff itself counts). */
export function classifyExpiry(expiresAt: Date | null, now: Date, warningDays: number): ExpiryState {
  if (expiresAt === null) return "none";
  if (expiresAt.getTime() <= now.getTime()) return "expired";
  return expiresAt.getTime() <= expiryCutoff(now, warningDays).getTime() ? "expiring" : "later";
}

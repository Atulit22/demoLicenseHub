// Money is an integer number of minor units (cents) in a stated currency. Floats never carry money.

export type Currency = string;
export const CURRENCY_RE = /^[A-Z]{3}$/;

export const isCurrency = (v: unknown): v is Currency => typeof v === "string" && CURRENCY_RE.test(v);
export const isCents = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

export function assertCents(v: unknown, what = "amount"): number {
  if (!isCents(v)) throw new RangeError(`${what} must be a non-negative integer number of cents`);
  return v;
}

/** Percentage of `cents` at `bps` basis points (1 bp = 0.01%), rounded half up, integer maths only. */
export function percentOf(cents: number, bps: number): number {
  assertCents(cents);
  if (!Number.isSafeInteger(bps) || bps < 0) throw new RangeError("bps must be a non-negative integer");
  return Math.floor((cents * bps + 5_000) / 10_000);
}

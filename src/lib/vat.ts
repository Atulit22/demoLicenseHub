// Demo VAT. One flat, illustrative rate; there is no country selector or real tax logic in this demo.
// All amounts are integer cents so there is no floating-point drift.

/** 19.00% expressed in basis points. Replace with real per-country rates in a later phase. */
export const DEMO_VAT_RATE_BPS = 1900;
export const DEMO_VAT_LABEL = `Demo VAT (${DEMO_VAT_RATE_BPS / 100}%)`;

/** VAT on a net amount, rounded to the nearest cent. */
export function calculateVat(netCents: number, rateBps: number = DEMO_VAT_RATE_BPS): number {
  return Math.round((netCents * rateBps) / 10_000);
}

export interface VatBreakdown {
  netCents: number;
  vatCents: number;
  grossCents: number;
}

export function withVat(netCents: number, rateBps: number = DEMO_VAT_RATE_BPS): VatBreakdown {
  const vatCents = calculateVat(netCents, rateBps);
  return { netCents, vatCents, grossCents: netCents + vatCents };
}

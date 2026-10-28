// Small strict input validation for API bodies. Unknown keys are rejected, not ignored: a client that sends
// a `price` or `total` field gets an error instead of a silently dropped one.

export type Result<T> = { ok: true; value: T } | { ok: false; errors: string[] };
export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const fail = <T = never>(...errors: string[]): Result<T> => ({ ok: false, errors });

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/;
export const isId = (v: unknown): v is string => typeof v === "string" && ID_RE.test(v);
export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Keys no client may send, because the server decides them. Reported by name so the mistake is obvious. */
export const SERVER_OWNED_FIELDS = ["price", "unitPrice", "unitPriceCents", "priceCents", "total", "totalCents", "subtotal", "subtotalCents", "tax", "taxCents", "taxRate", "discount", "discountCents", "currency", "status", "paymentStatus", "fulfilmentStatus"] as const;

/** Rejects any key outside `allowed`, with a specific message for server-owned money/status fields. */
export function unknownKeys(body: Record<string, unknown>, allowed: readonly string[]): string[] {
  const errors: string[] = [];
  for (const key of Object.keys(body)) {
    if (allowed.includes(key)) continue;
    errors.push((SERVER_OWNED_FIELDS as readonly string[]).includes(key) ? `"${key}" is calculated by the server and cannot be submitted` : `unknown field "${key}"`);
  }
  return errors;
}

export function parseAddCartItem(input: unknown): Result<{ variantId: string; quantity: number }> {
  if (!isRecord(input)) return fail("body must be a JSON object");
  const errors = unknownKeys(input, ["variantId", "quantity"]);
  if (!isId(input.variantId)) errors.push("variantId must be a valid product id");
  const q = input.quantity ?? 1;
  if (typeof q !== "number" || !Number.isInteger(q) || q < 1 || q > 99) errors.push("quantity must be a whole number from 1 to 99");
  return errors.length ? fail(...errors) : ok({ variantId: input.variantId as string, quantity: q as number });
}

const COUNTRY_RE = /^[A-Z]{2}$/;
const text = (v: unknown, max: number) => typeof v === "string" && v.trim().length > 0 && v.length <= max;
const optText = (v: unknown, max: number) => v === undefined || v === null || (typeof v === "string" && v.length <= max);

export interface AddressInput {
  name: string;
  company: string | null;
  line1: string;
  line2: string | null;
  city: string;
  region: string | null;
  postalCode: string | null;
  countryCode: string;
  vatId: string | null;
}

export function parseAddress(input: unknown): Result<AddressInput> {
  if (!isRecord(input)) return fail("address must be an object");
  const errors = unknownKeys(input, ["name", "company", "line1", "line2", "city", "region", "postalCode", "countryCode", "vatId"]);
  if (!text(input.name, 200)) errors.push("name is required");
  if (!text(input.line1, 200)) errors.push("line1 is required");
  if (!text(input.city, 120)) errors.push("city is required");
  if (typeof input.countryCode !== "string" || !COUNTRY_RE.test(input.countryCode)) errors.push("countryCode must be an ISO 3166-1 alpha-2 code in capitals");
  for (const [k, max] of [["company", 200], ["line2", 200], ["region", 120], ["postalCode", 20], ["vatId", 30]] as const) if (!optText(input[k], max)) errors.push(`${k} is too long or not text`);
  if (errors.length) return fail(...errors);
  const s = (k: string) => (typeof input[k] === "string" && (input[k] as string).trim() ? (input[k] as string).trim() : null);
  return ok({ name: s("name")!, company: s("company"), line1: s("line1")!, line2: s("line2"), city: s("city")!, region: s("region"), postalCode: s("postalCode"), countryCode: input.countryCode as string, vatId: s("vatId") });
}

export function parseEmail(v: unknown): Result<string> {
  const email = typeof v === "string" ? v.trim() : "";
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail("email is not valid");
  return ok(email.toLowerCase());
}

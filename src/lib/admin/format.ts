// Display and input helpers for the admin screens. Pure, no I/O, safe in server and browser code.
//
// Money is an integer number of minor units. It is formatted by splitting the integer (no division into a float) and
// parsed from text the same way, so no price ever passes through floating-point arithmetic.

const MONEY_INPUT = /^(\d{1,7})(?:[.,](\d{1,2}))?$/;

/** "49.90" or "49,9" or "50" -> cents. Returns null for anything that is not a plain non-negative amount with at most two decimals. */
export function parseMoneyInput(text: string): number | null {
  const m = MONEY_INPUT.exec(text.trim());
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
}

/** cents -> "49.90", for putting an existing price back into an input. */
export function centsToInput(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return "";
  return `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

/** 4990, "EUR" -> "€49.90". Falls back to "49.90 XYZ" for a currency the runtime does not know. */
export function formatMoney(cents: number | null | undefined, currency: string): string {
  if (cents === null || cents === undefined) return "—";
  const decimal = centsToInput(cents) as `${number}`;
  try {
    return new Intl.NumberFormat("en-IE", { style: "currency", currency }).format(decimal);
  } catch {
    return `${decimal} ${currency}`;
  }
}

const dateTime = new Intl.DateTimeFormat("en-GB", { year: "numeric", month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "UTC", hour12: false });
const dateOnly = new Intl.DateTimeFormat("en-GB", { year: "numeric", month: "short", day: "2-digit", timeZone: "UTC" });

/** Always UTC, so a server render and a browser render of the same instant read the same. */
export function formatDateTime(value: Date | string | null | undefined): string {
  if (!value) return "—";
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? "—" : `${dateTime.format(d)} UTC`;
}
export function formatDate(value: Date | string | null | undefined): string {
  if (!value) return "—";
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? "—" : dateOnly.format(d);
}

export const formatBps = (bps: number): string => `${Math.trunc(bps / 100)}.${String(Math.abs(bps) % 100).padStart(2, "0")}%`;

/** "reference_only" -> "Reference only" */
export const humanize = (value: string): string => {
  const s = value.replace(/[_-]+/g, " ").trim();
  return s ? s[0].toUpperCase() + s.slice(1) : s;
};

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

/** Position text for a paged table: "26–50 of 138". */
export function rangeText(page: number, pageSize: number, shown: number, total: number): string {
  if (total === 0 || shown === 0) return `0 of ${total.toLocaleString("en-GB")}`;
  const first = (page - 1) * pageSize + 1;
  return `${first.toLocaleString("en-GB")}–${(first + shown - 1).toLocaleString("en-GB")} of ${total.toLocaleString("en-GB")}`;
}

/**
 * The status the Tresbizz team thinks in, derived from the order's real states (nothing is stored under these names, so they cannot drift from the
 * state machine): a paid order nobody has delivered is "Awaiting manual fulfilment"; "Refund requested" shows while a refund is in progress.
 */
export function orderStatusLabel(o: { status: string; paymentStatus: string; fulfilmentStatus: string }, refundInProgress = false): string {
  if (o.status === "refunded") return "Refunded";
  if (refundInProgress) return "Refund requested";
  if (o.status === "partially_refunded") return "Partially refunded";
  if (o.status === "cancelled") return "Cancelled";
  if (o.status === "failed") return "Failed";
  if (o.status === "pending" || o.status === "payment_pending") return "Pending payment";
  if (o.fulfilmentStatus === "fulfilled" || o.status === "fulfilled" || o.status === "completed") return "Fulfilled";
  if (o.status === "processing") return "Processing";
  if (o.status === "paid") return "Awaiting manual fulfilment";
  return humanize(o.status);
}

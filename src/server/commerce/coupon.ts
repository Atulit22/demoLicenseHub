// Discount codes. Pure functions over plain data: whether a code may be used now, by this customer, and how much it takes off which lines.
//
// Rules (the database enforces the shape too, migration 20261113000000_coupons):
//   - percent: 1..9000 basis points (0.01% .. 90%) of the eligible lines' amount. fixed: an amount in ONE currency.
//   - The discount applies to eligible lines BEFORE tax, in each line's own price basis, and is shared across them in proportion to their
//     amounts (largest remainder, deterministic). Tax is then calculated on what is left, so a discount never leaves tax on money not charged.
//   - An order is never discounted to zero: the discount is capped at the eligible amount minus one cent. Payment providers cannot take a zero
//     payment, and a free order would need a separate (non-payment) fulfilment path that does not exist.
//   - Usage limits count redemptions of LIVE orders only; the repository counts them under a lock on the coupon row, so two checkouts can
//     never both take the last use.

import type { Currency } from "./money";

export type CouponKind = "percent" | "fixed";

export interface CouponRule {
  id: string;
  code: string;
  kind: CouponKind;
  percentBps: number | null;
  amountCents: number | null;
  currency: Currency | null;
  minSubtotalCents: number | null;
  /** Scope: null = any. Matched against the variant's family. */
  publisherId: string | null;
  categoryId: string | null;
  startsAt: Date | null;
  endsAt: Date | null;
  maxRedemptions: number | null;
  maxPerCustomer: number | null;
  firstOrderOnly: boolean;
  active: boolean;
}

export type CouponRefusal =
  | "not_found"
  | "inactive"
  | "not_started"
  | "expired"
  | "exhausted"
  | "customer_limit"
  | "first_order_only"
  | "first_order_in_use"
  | "min_subtotal"
  | "not_eligible"
  | "currency";

export const COUPON_REFUSAL_TEXT: Record<CouponRefusal, string> = {
  not_found: "That discount code is not valid.",
  inactive: "That discount code is no longer active.",
  not_started: "That discount code is not active yet.",
  expired: "That discount code has expired.",
  exhausted: "That discount code has been used up.",
  customer_limit: "You have already used that discount code.",
  first_order_only: "That discount code is only for a first order.",
  first_order_in_use: "You already have an order waiting for payment that uses a first-order discount. Pay for it or cancel it first.",
  min_subtotal: "Your basket does not reach the minimum amount for that discount code.",
  not_eligible: "That discount code does not apply to anything in your basket.",
  currency: "That discount code cannot be used in this currency.",
};

const CODE_RE = /^[A-Z0-9_-]{3,40}$/;

/** Normalises what a customer typed: trimmed, upper case. Null when it can never be a code (so it is refused without a database read). */
export function normaliseCode(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const code = input.trim().toUpperCase();
  return CODE_RE.test(code) ? code : null;
}

export interface CouponUsage {
  /** Redemptions by live orders (not failed or cancelled), every customer. */
  total: number;
  /** The same, this customer only. */
  byCustomer: number;
  /** This customer's orders that were ever paid. */
  customerPaidOrders: number;
  /** This customer's LIVE orders (not failed or cancelled) that hold a first-order code: any such code, not only the one being tried. */
  customerLiveFirstOrderOrders: number;
}

/** Whether the coupon may be used now by this customer, ignoring the basket. */
export function checkCouponUsable(c: CouponRule, usage: CouponUsage, now: Date): CouponRefusal | null {
  if (!c.active) return "inactive";
  if (c.startsAt && now < c.startsAt) return "not_started";
  if (c.endsAt && now >= c.endsAt) return "expired";
  if (c.maxRedemptions !== null && usage.total >= c.maxRedemptions) return "exhausted";
  if (c.maxPerCustomer !== null && usage.byCustomer >= c.maxPerCustomer) return "customer_limit";
  if (c.firstOrderOnly && usage.customerPaidOrders > 0) return "first_order_only";
  // One live order per customer may hold a first-order discount, whichever first-order code it used. It is released when that order is
  // cancelled, expires or fails (it stops being live); a paid order is caught by the rule above.
  if (c.firstOrderOnly && usage.customerLiveFirstOrderOrders > 0) return "first_order_in_use";
  return null;
}

export interface DiscountLine {
  /** Any stable key (the order line id). */
  key: string;
  /** quantity x unit price, in the line's own basis. */
  amountCents: number;
  eligible: boolean;
}

export type DiscountResult = { ok: true; totalCents: number; perLine: Map<string, number> } | { ok: false; reason: CouponRefusal };

/**
 * How much the coupon takes off, and from which lines. `currency` is the basket's currency. The minimum spend is measured on the WHOLE
 * basket (before tax), the discount on the eligible lines only.
 */
export function computeDiscount(c: CouponRule, lines: readonly DiscountLine[], currency: Currency): DiscountResult {
  const basket = lines.reduce((s, l) => s + l.amountCents, 0);
  if (c.minSubtotalCents !== null && basket < c.minSubtotalCents) return { ok: false, reason: "min_subtotal" };
  const eligible = lines.filter((l) => l.eligible && l.amountCents > 0);
  const base = eligible.reduce((s, l) => s + l.amountCents, 0);
  if (base <= 0) return { ok: false, reason: "not_eligible" };

  let wanted: number;
  if (c.kind === "percent") {
    if (c.percentBps === null || c.percentBps < 1 || c.percentBps > 9000) return { ok: false, reason: "inactive" };
    wanted = Math.floor((base * c.percentBps) / 10_000);
  } else {
    if (c.amountCents === null || c.amountCents <= 0) return { ok: false, reason: "inactive" };
    if (c.currency !== currency) return { ok: false, reason: "currency" };
    wanted = c.amountCents;
  }
  const totalCents = Math.min(wanted, base - 1);
  if (totalCents <= 0) return { ok: false, reason: "not_eligible" };

  // Proportional shares, floored; the remaining cents go to the largest fractional parts (ties: the earlier line). Each share is at most
  // its line's amount because the total is below the base.
  const raw = eligible.map((l) => ({ key: l.key, exact: (totalCents * l.amountCents) / base, amount: l.amountCents }));
  const perLine = new Map<string, number>();
  let given = 0;
  for (const r of raw) {
    const share = Math.floor(r.exact);
    perLine.set(r.key, share);
    given += share;
  }
  const order = raw.map((r, i) => ({ i, frac: r.exact - Math.floor(r.exact) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0; given < totalCents; k = (k + 1) % order.length) {
    const r = raw[order[k].i];
    const cur = perLine.get(r.key)!;
    if (cur < r.amount) {
      perLine.set(r.key, cur + 1);
      given++;
    }
  }
  return { ok: true, totalCents, perLine };
}

/** A short human description: "10% off", "€5.00 off". Formatting of money is the caller's; this returns the parts. */
export function describeCoupon(c: Pick<CouponRule, "kind" | "percentBps" | "amountCents" | "currency">): { kind: CouponKind; percent: number | null; amountCents: number | null; currency: string | null } {
  return { kind: c.kind, percent: c.kind === "percent" && c.percentBps !== null ? c.percentBps / 100 : null, amountCents: c.kind === "fixed" ? c.amountCents : null, currency: c.currency };
}

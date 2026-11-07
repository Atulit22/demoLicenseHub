// Order creation and status changes. Pure functions over plain data.
//
// An order is priced from the server's CURRENT variant record at the moment it is created, then copies
// everything it needs (name, SKU, licence terms, prices, tax rate, addresses). After that it never reads
// the product again: editing or deleting a product tomorrow cannot change an old order.

import { randomBytes } from "node:crypto";
import type { Cart } from "./cart";
import type { Currency } from "./money";
import { assertFulfilmentTransition, assertOrderTransition, assertPaymentTransition, TransitionError } from "./status";
import type { FulfilmentStatus, OrderStatus, PaymentStatus } from "./status";
import { computeDiscount, type CouponRefusal, type CouponRule } from "./coupon";
import { calculateTax, type TaxConfig, type TaxResult } from "./tax";
import type { AddressInput } from "./validation";
import { orderability, type CommerceVariant, type NotOrderableReason } from "./variant";

export interface OrderLine {
  id: string;
  /** Link to the live variant, for fulfilment and reporting only. The fields below are the truth about the sale. */
  variantId: string;
  productName: string;
  variantLabel: string | null;
  publisherName: string;
  sku: string | null;
  productSnapshot: Readonly<{
    slug: string;
    licenceType: CommerceVariant["licenceType"];
    termMonths: number | null;
    devices: number | null;
    users: number | null;
    region: string | null;
    platforms: readonly string[];
    taxClass: CommerceVariant["taxClass"];
  }>;
  quantity: number;
  /** The variant's price as sold: tax-exclusive unless the variant's price was tax-inclusive (net = totalCents - taxCents). */
  unitPriceCents: number;
  taxRateBps: number;
  /** Discount taken off this line before tax, in the line's own price basis (0 without a coupon). */
  discountCents: number;
  taxCents: number;
  /** Gross line total after the discount: net + tax. */
  totalCents: number;
}

export interface OrderEvent {
  from: OrderStatus | null;
  to: OrderStatus;
  actor: string;
  reason: string | null;
  at: Date;
}

export interface Order {
  id: string;
  orderNumber: string;
  customerId: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  fulfilmentStatus: FulfilmentStatus;
  currency: Currency;
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
  taxBasis: string;
  /** The discount code applied, upper case; null without one. */
  couponCode: string | null;
  billingAddress: Readonly<AddressInput>;
  shippingAddress: Readonly<AddressInput> | null;
  items: readonly OrderLine[];
  events: readonly OrderEvent[];
  createdAt: Date;
  placedAt: Date | null;
}

export type CreateOrderError =
  | { code: "empty_cart" }
  | { code: "not_orderable"; variantId: string; reason: NotOrderableReason | "variant_not_found" }
  | { code: "price_changed"; variantId: string; snapshotCents: number; currentCents: number }
  | { code: "currency_mismatch" }
  | { code: "insufficient_stock" }
  /** Over a configured fraud limit (C6): the customer's first order, or the day's total, would exceed it. */
  | { code: "spend_limit"; limit: "first_order" | "daily" }
  /** The discount code cannot be used for this basket (or at all). */
  | { code: "coupon_invalid"; reason: CouponRefusal }
  | { code: "tax_unavailable"; variantId: string; tax: Exclude<TaxResult, { status: "calculated" }>["status"] };

export type CreateOrderResult = { ok: true; order: Order } | { ok: false; error: CreateOrderError };

export interface CreateOrderInput {
  id: string;
  orderNumber: string;
  customerId: string;
  cart: Cart;
  lookup: (variantId: string) => CommerceVariant | null;
  billingAddress: AddressInput;
  shippingAddress?: AddressInput | null;
  taxConfig: TaxConfig;
  commerceEnabled: boolean;
  /** A discount code already checked for usability (dates, limits) by the caller; this function checks it against the basket. */
  coupon?: { rule: CouponRule; eligible: (variant: CommerceVariant) => boolean } | null;
  now: Date;
}

/** Day-stamped, unguessable-enough number: LH-20261026-7K3QXMD2. Randomness is injectable for tests. */
export function generateOrderNumber(now: Date, random: (n: number) => Uint8Array = randomBytes): string {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O/1/I/L
  const bytes = random(8);
  const suffix = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
  return `LH-${now.toISOString().slice(0, 10).replaceAll("-", "")}-${suffix}`;
}

export function createOrder(input: CreateOrderInput): CreateOrderResult {
  const { cart, lookup, commerceEnabled, now } = input;
  const err = (error: CreateOrderError): CreateOrderResult => ({ ok: false, error });
  if (cart.items.length === 0) return err({ code: "empty_cart" });

  // Pass 1: every line orderable, at the price the customer saw, in one currency.
  const priced: { item: Cart["items"][number]; variant: CommerceVariant; unitPriceCents: number; taxInclusive: boolean; amount: number; key: string }[] = [];
  let currency: Currency | null = null;
  for (const item of cart.items) {
    const variant = lookup(item.variantId);
    if (!variant) return err({ code: "not_orderable", variantId: item.variantId, reason: "variant_not_found" });
    const o = orderability(variant, commerceEnabled);
    if (!o.orderable) return err({ code: "not_orderable", variantId: item.variantId, reason: o.reason });
    // The cart's snapshot is what the customer saw. If the server's price moved, they must confirm again.
    if (o.unitPriceCents !== item.unitPriceCents) return err({ code: "price_changed", variantId: item.variantId, snapshotCents: item.unitPriceCents, currentCents: o.unitPriceCents });
    if (currency !== null && currency !== o.currency) return err({ code: "currency_mismatch" });
    currency = o.currency;
    priced.push({ item, variant, unitPriceCents: o.unitPriceCents, taxInclusive: o.taxInclusive, amount: o.unitPriceCents * item.quantity, key: `${input.id}:${priced.length + 1}` });
  }

  // Pass 2: the discount, shared across the eligible lines before tax.
  let perLine = new Map<string, number>();
  const coupon = input.coupon ?? null;
  if (coupon) {
    const d = computeDiscount(coupon.rule, priced.map((p) => ({ key: p.key, amountCents: p.amount, eligible: coupon.eligible(p.variant) })), currency!);
    if (!d.ok) return err({ code: "coupon_invalid", reason: d.reason });
    perLine = d.perLine;
  }

  // Pass 3: tax on what is actually charged, and the snapshots.
  const lines: OrderLine[] = [];
  const rules = new Set<string>();
  for (const p of priced) {
    const { item, variant } = p;
    const discount = perLine.get(p.key) ?? 0;
    const tax = calculateTax({ config: input.taxConfig, country: input.billingAddress.countryCode, taxClass: variant.taxClass, amountCents: p.amount - discount, amountIncludesTax: p.taxInclusive });
    if (tax.status !== "calculated") return err({ code: "tax_unavailable", variantId: item.variantId, tax: tax.status });
    rules.add(`rule:${tax.ruleId}`);

    lines.push({
      id: p.key,
      variantId: variant.id,
      productName: variant.name,
      variantLabel: variant.variantLabel,
      publisherName: variant.publisherName,
      sku: variant.sku,
      productSnapshot: Object.freeze({
        slug: variant.slug,
        licenceType: variant.licenceType,
        termMonths: variant.termMonths,
        devices: variant.devices,
        users: variant.users,
        region: variant.region,
        platforms: Object.freeze([...variant.platforms]),
        taxClass: variant.taxClass,
      }),
      quantity: item.quantity,
      unitPriceCents: p.unitPriceCents,
      taxRateBps: tax.rateBps,
      discountCents: discount,
      taxCents: tax.taxCents,
      totalCents: tax.grossCents,
    });
  }

  // subtotal = what the lines cost before the discount (net; for tax-inclusive lines, gross less their tax), so that
  // total = subtotal - discount + tax always holds.
  const discountCents = lines.reduce((s, l) => s + l.discountCents, 0);
  const subtotalCents = lines.reduce((s, l) => s + (l.totalCents - l.taxCents), 0) + discountCents;
  const taxCents = lines.reduce((s, l) => s + l.taxCents, 0);
  return {
    ok: true,
    order: {
      id: input.id,
      orderNumber: input.orderNumber,
      customerId: input.customerId,
      status: "pending",
      paymentStatus: "unpaid",
      fulfilmentStatus: "unfulfilled",
      currency: currency!,
      subtotalCents,
      discountCents,
      taxCents,
      totalCents: subtotalCents - discountCents + taxCents,
      taxBasis: [...rules].sort().join(","),
      couponCode: coupon ? coupon.rule.code : null,
      billingAddress: Object.freeze({ ...input.billingAddress }),
      shippingAddress: input.shippingAddress ? Object.freeze({ ...input.shippingAddress }) : null,
      items: Object.freeze(lines),
      events: [{ from: null, to: "pending", actor: "system", reason: "order created", at: now }],
      createdAt: now,
      placedAt: null,
    },
  };
}

/**
 * True when the stored amounts agree with each other: every line is quantity x unit price (net or gross, depending on the
 * price basis it was sold at), and the order totals are the sums of the lines. It re-derives from the order's own snapshot,
 * not from today's catalogue, so a later price change cannot fail an order the customer already agreed to.
 */
export function orderTotalsConsistent(order: Order): boolean {
  if (order.items.length === 0) return false;
  let net = 0;
  let tax = 0;
  let discount = 0;
  for (const l of order.items) {
    if (!Number.isInteger(l.quantity) || l.quantity < 1) return false;
    const d = l.discountCents ?? 0;
    if (!Number.isInteger(d) || d < 0) return false;
    const expected = l.unitPriceCents * l.quantity - d;
    if (expected < 0) return false;
    if (l.totalCents !== expected && l.totalCents - l.taxCents !== expected) return false;
    net += l.totalCents - l.taxCents;
    tax += l.taxCents;
    discount += d;
  }
  return order.discountCents === discount && order.subtotalCents === net + discount && order.taxCents === tax && order.totalCents === order.subtotalCents - order.discountCents + order.taxCents && order.totalCents > 0;
}

// ---------- status changes ----------

export interface Actor {
  /** "system", "customer:<id>", "admin:<id>", "webhook:<provider>" */
  id: string;
}

/**
 * Moves the order along its state machine and records the change. Beyond the allowed-transition table,
 * the order's payment and fulfilment state must agree: it cannot be `paid` unless the payment is paid,
 * or `fulfilled` unless fulfilment is.
 */
export function transitionOrder(order: Order, to: OrderStatus, actor: Actor, reason: string | null, now: Date): Order {
  assertOrderTransition(order.status, to);
  if ((to === "paid" || to === "processing") && order.paymentStatus !== "paid") throw new TransitionError("order requires a paid payment", order.status, to);
  if ((to === "fulfilled" || to === "completed") && order.fulfilmentStatus !== "fulfilled") throw new TransitionError("order requires fulfilled licences", order.status, to);
  return {
    ...order,
    status: to,
    placedAt: to === "payment_pending" && !order.placedAt ? now : order.placedAt,
    events: [...order.events, { from: order.status, to, actor: actor.id, reason, at: now }],
  };
}

export function setPaymentStatus(order: Order, to: PaymentStatus): Order {
  if (order.paymentStatus === to) return order;
  assertPaymentTransition(order.paymentStatus, to);
  return { ...order, paymentStatus: to };
}

export function setFulfilmentStatus(order: Order, to: FulfilmentStatus): Order {
  if (order.fulfilmentStatus === to) return order;
  assertFulfilmentTransition(order.fulfilmentStatus, to);
  return { ...order, fulfilmentStatus: to };
}

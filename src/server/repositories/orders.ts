// Order persistence. createOrderFromCart turns the customer's server cart into an order in ONE transaction:
//
//   lock cart -> (replay? return the existing order) -> load current variants from the database
//   -> domain createOrder (re-prices, calculates tax, builds snapshots) -> insert Order + OrderItems
//   + the first status event -> mark the cart converted
//
// If any step fails, nothing is written. Nothing the client sends is a price, tax or total: the only inputs
// are the customer, an idempotency key and the addresses; every amount comes from the database via the domain.
// Historical truth: an order row copies name, SKU, label, publisher, licence terms, prices, tax and both
// addresses. It keeps a link to the variant (SET NULL if the product is deleted) only for fulfilment and
// reporting; no read of an order ever joins to today's product.

import { recordReleases } from "./fulfilmentEvents";
import { randomUUID } from "node:crypto";
import { inTransaction, isUniqueViolation, type Db, type Prisma, type PrismaClient } from "../db/prisma";
import { createOrder, generateOrderNumber, transitionOrder, type Actor, type CreateOrderError, type Order, type OrderLine } from "../commerce/order";
import type { TaxConfig } from "../commerce/tax";
import type { OrderStatus } from "../commerce/status";
import type { AddressInput } from "../commerce/validation";
import { LicenceError } from "../commerce/licence";
import { loadDomainCart, lockCart } from "./carts";
import { snapshotAddress } from "./customers";
import { DEFAULT_CURRENCY, getVariantsByIds, lookupFrom } from "./products";
import { RESERVATION_TTL_MS, reserveInTransaction } from "./reservations";
import { recordRedemption, resolveCoupon, type ResolvedCoupon } from "./coupons";

export const orderSelect = {
  id: true, orderNumber: true, customerId: true, status: true, paymentStatus: true, fulfilmentStatus: true, currency: true,
  subtotalCents: true, discountCents: true, taxCents: true, totalCents: true, taxBasis: true, couponCode: true, billingAddress: true, shippingAddress: true,
  placedAt: true, createdAt: true,
  items: { select: { id: true, variantId: true, productName: true, variantLabel: true, publisherName: true, sku: true, productSnapshot: true, quantity: true, unitPriceCents: true, taxRateBps: true, discountCents: true, taxCents: true, totalCents: true }, orderBy: { id: "asc" as const } },
  events: { select: { fromStatus: true, toStatus: true, actor: true, reason: true, createdAt: true }, orderBy: [{ createdAt: "asc" as const }, { id: "asc" as const }] },
} satisfies Prisma.OrderSelect;
type OrderRow = Prisma.OrderGetPayload<{ select: typeof orderSelect }>;

export function toDomainOrder(row: OrderRow): Order {
  return {
    id: row.id,
    orderNumber: row.orderNumber,
    customerId: row.customerId,
    status: row.status,
    paymentStatus: row.paymentStatus,
    fulfilmentStatus: row.fulfilmentStatus,
    currency: row.currency,
    subtotalCents: row.subtotalCents,
    discountCents: row.discountCents,
    taxCents: row.taxCents,
    totalCents: row.totalCents,
    taxBasis: row.taxBasis,
    couponCode: row.couponCode,
    billingAddress: row.billingAddress as unknown as AddressInput,
    shippingAddress: (row.shippingAddress as unknown as AddressInput | null) ?? null,
    items: row.items.map((i): OrderLine => ({
      id: i.id,
      variantId: i.variantId ?? "",
      productName: i.productName,
      variantLabel: i.variantLabel,
      publisherName: i.publisherName,
      sku: i.sku,
      productSnapshot: i.productSnapshot as unknown as OrderLine["productSnapshot"],
      quantity: i.quantity,
      unitPriceCents: i.unitPriceCents,
      taxRateBps: i.taxRateBps,
      discountCents: i.discountCents,
      taxCents: i.taxCents,
      totalCents: i.totalCents,
    })),
    events: row.events.map((e) => ({ from: e.fromStatus, to: e.toStatus, actor: e.actor, reason: e.reason, at: e.createdAt })),
    createdAt: row.createdAt,
    placedAt: row.placedAt,
  };
}

export const lockOrder = (tx: Prisma.TransactionClient, id: string) => tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${id} FOR UPDATE`;

/** Owner-scoped read: null for a missing order and for someone else's (the caller answers 404 either way). */
export async function getOrderForCustomer(db: Db, customerId: string, orderId: string): Promise<Order | null> {
  const row = await db.order.findFirst({ where: { id: orderId, customerId }, select: orderSelect });
  return row ? toDomainOrder(row) : null;
}

/** Unscoped read for server-side flows that have already authorised the caller (webhooks, fulfilment). */
export async function getOrderById(db: Db, orderId: string): Promise<Order | null> {
  const row = await db.order.findUnique({ where: { id: orderId }, select: orderSelect });
  return row ? toDomainOrder(row) : null;
}

export interface OrderSummary {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  paymentStatus: string;
  currency: string;
  totalCents: number;
  itemCount: number;
  createdAt: Date;
}

/** Newest first, bounded, cursor-paged. No items are loaded: one query plus the count. */
export async function listOrdersForCustomer(db: Db, customerId: string, opts: { limit?: number; cursor?: string } = {}): Promise<{ orders: OrderSummary[]; nextCursor: string | null }> {
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 50);
  const rows = await db.order.findMany({
    where: { customerId },
    select: { id: true, orderNumber: true, status: true, paymentStatus: true, currency: true, totalCents: true, createdAt: true, _count: { select: { items: true } } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
  });
  const page = rows.slice(0, limit);
  return {
    orders: page.map((r) => ({ id: r.id, orderNumber: r.orderNumber, status: r.status, paymentStatus: r.paymentStatus, currency: r.currency, totalCents: r.totalCents, itemCount: r._count.items, createdAt: r.createdAt })),
    nextCursor: rows.length > limit ? page[page.length - 1].id : null,
  };
}

// ---------- create ----------

export interface CreateOrderRequest {
  customerId: string;
  /** Required: the same (customer, key) always returns the same order. */
  idempotencyKey: string;
  billingAddress: AddressInput;
  shippingAddress?: AddressInput | null;
  taxConfig: TaxConfig;
  commerceEnabled: boolean;
  /** What the customer agreed to (already validated against the current legal versions). Recorded with the order. */
  consent?: { termsVersion: string; withdrawalVersion: string; ipHash: string | null };
  /** Fraud limits in cents (C6); null/absent = unlimited. */
  limits?: { firstOrderCapCents: number | null; dailySpendCapCents: number | null };
  /** A discount code as the customer typed it. Checked (and its use counted) under a lock in the order's own transaction. */
  couponCode?: string | null;
  /** What the customer typed in the checkout note box (already validated: trimmed, at most 1000 characters). Shown to staff only. */
  customerNote?: string | null;
  /** The phone number from the checkout form (validated by parseCustomerPhone), or null. Shown to staff and in the team notification only. */
  customerPhone?: string | null;
  now: Date;
}

class OrderStockError extends Error {}

export type CreateOrderOutcome = { ok: true; order: Order; created: boolean } | { ok: false; error: CreateOrderError };

export async function createOrderFromCart(client: PrismaClient, req: CreateOrderRequest): Promise<CreateOrderOutcome> {
  const replay = await findByIdempotencyKey(client, req.customerId, req.idempotencyKey);
  if (replay) return { ok: true, order: replay, created: false };

  for (let attempt = 1; ; attempt++) {
    try {
      return await inTransaction(client, async (tx) => {
        const open = await tx.cart.findFirst({ where: { customerId: req.customerId, status: "open" }, select: { id: true } });
        if (open) await lockCart(tx, open.id);
        // Re-check after the lock: a concurrent request with the same key may have just committed.
        const again = await findByIdempotencyKey(tx, req.customerId, req.idempotencyKey);
        if (again) return { ok: true, order: again, created: false } as const;
        if (!open) return { ok: false, error: { code: "empty_cart" } } as const;

        const cart = await loadDomainCart(tx, { customerId: req.customerId }, req.now);
        if (!cart) return { ok: false, error: { code: "empty_cart" } } as const;
        const variants = await getVariantsByIds(tx, cart.items.map((i) => i.variantId), cart.currency ?? DEFAULT_CURRENCY, req.now);
        let coupon: Extract<ResolvedCoupon, { ok: true }> | null = null;
        if (req.couponCode) {
          const c = await resolveCoupon(tx, req.couponCode, req.customerId, req.now, { lock: true });
          if (!c.ok) return { ok: false, error: { code: "coupon_invalid", reason: c.reason } } as const;
          coupon = c;
        }
        const orderId = randomUUID();
        const result = createOrder({
          id: orderId,
          orderNumber: generateOrderNumber(req.now),
          customerId: req.customerId,
          cart,
          lookup: lookupFrom(variants),
          billingAddress: snapshotAddress(req.billingAddress),
          shippingAddress: req.shippingAddress ? snapshotAddress(req.shippingAddress) : null,
          taxConfig: req.taxConfig,
          commerceEnabled: req.commerceEnabled,
          coupon,
          now: req.now,
        });
        if (!result.ok) return { ok: false, error: result.error } as const;

        const o = result.order;
        const over = await exceedsSpendLimit(tx, req.customerId, o.totalCents, req.limits, req.now);
        if (over) return { ok: false, error: { code: "spend_limit", limit: over } } as const;
        await tx.order.create({
          data: {
            id: o.id, orderNumber: o.orderNumber, customerId: o.customerId, status: o.status, paymentStatus: o.paymentStatus, fulfilmentStatus: o.fulfilmentStatus,
            currency: o.currency, subtotalCents: o.subtotalCents, discountCents: o.discountCents, taxCents: o.taxCents, totalCents: o.totalCents, taxBasis: o.taxBasis, couponCode: o.couponCode,
            billingAddress: o.billingAddress as unknown as Prisma.InputJsonValue,
            shippingAddress: o.shippingAddress ? (o.shippingAddress as unknown as Prisma.InputJsonValue) : undefined,
            idempotencyKey: req.idempotencyKey,
            customerNote: req.customerNote ?? null,
            customerPhone: req.customerPhone ?? null,
            ...(req.consent ? { termsVersion: req.consent.termsVersion, termsAcceptedAt: req.now, withdrawalAckVersion: req.consent.withdrawalVersion, withdrawalAckAt: req.now, consentIpHash: req.consent.ipHash } : {}),
            items: { create: o.items.map((l) => ({ id: l.id, variantId: l.variantId, productName: l.productName, variantLabel: l.variantLabel, publisherName: l.publisherName, sku: l.sku, productSnapshot: l.productSnapshot as unknown as Prisma.InputJsonValue, quantity: l.quantity, unitPriceCents: l.unitPriceCents, taxRateBps: l.taxRateBps, discountCents: l.discountCents, taxCents: l.taxCents, totalCents: l.totalCents })) },
            events: { create: o.events.map((e) => ({ fromStatus: e.from, toStatus: e.to, actor: e.actor, reason: e.reason, createdAt: e.at })) },
          },
        });
        if (coupon && o.discountCents > 0) await recordRedemption(tx, { couponId: coupon.rule.id, code: coupon.rule.code, orderId: o.id, customerId: o.customerId, discountCents: o.discountCents, currency: o.currency, firstOrderOnly: coupon.rule.firstOrderOnly, now: req.now });
        // Hold the keys now, in this transaction, so two buyers can never pay for the same last key. Only products sold from
        // licence keys are reserved here; one without any key inventory has nothing to hold. A shortage throws and rolls the
        // whole order back (the cart stays open).
        const variantIds = o.items.map((i) => i.variantId).filter((v): v is string => Boolean(v));
        const keyed = new Set((await tx.licenceInventory.groupBy({ by: ["variantId"], where: { variantId: { in: variantIds } } })).map((g) => g.variantId));
        const lines = o.items.filter((i) => i.variantId && keyed.has(i.variantId)).map((i) => ({ orderItemId: i.id, variantId: i.variantId as string, quantity: i.quantity }));
        try {
          await reserveInTransaction(tx, lines, req.now, RESERVATION_TTL_MS);
        } catch (e) {
          if (e instanceof LicenceError && e.code === "insufficient_stock") throw new OrderStockError();
          throw e;
        }
        await tx.cart.update({ where: { id: open.id }, data: { status: "converted" } });
        const saved = await tx.order.findUniqueOrThrow({ where: { id: o.id }, select: orderSelect });
        return { ok: true, order: toDomainOrder(saved), created: true } as const;
      });
    } catch (e) {
      if (e instanceof OrderStockError) return { ok: false, error: { code: "insufficient_stock" } };
      // A duplicate order number is astronomically unlikely but possible: try again with a new number.
      if (isUniqueViolation(e, "orderNumber") && attempt < 3) continue;
      // A concurrent identical request won the race for the idempotency key: return its order.
      if (isUniqueViolation(e, "idempotencyKey")) {
        const winner = await findByIdempotencyKey(client, req.customerId, req.idempotencyKey);
        if (winner) return { ok: true, order: winner, created: false };
      }
      throw e;
    }
  }
}

// ---------- quote ----------

export interface CartQuote {
  currency: string;
  subtotalCents: number;
  discountCents: number;
  /** The code that was applied (upper case), or null. */
  couponCode: string | null;
  taxCents: number;
  totalCents: number;
  lines: { productName: string; quantity: number; unitPriceCents: number; taxRateBps: number; discountCents: number; taxCents: number; totalCents: number }[];
}

/**
 * What the customer's cart would cost, tax included, for a billing country: the same calculation as creating the order (prices, rules,
 * tax), but nothing is written and no key is reserved. The checkout shows this BEFORE the customer commits; the order recomputes and
 * the server's figures at that moment are the ones charged. Errors are the order errors (price_changed, tax_unavailable, ...).
 */
export async function quoteCart(client: PrismaClient, req: { customerId: string; countryCode: string; taxConfig: TaxConfig; commerceEnabled: boolean; couponCode?: string | null; now: Date }): Promise<{ ok: true; quote: CartQuote } | { ok: false; error: CreateOrderError }> {
  const cart = await loadDomainCart(client, { customerId: req.customerId }, req.now);
  if (!cart || cart.items.length === 0) return { ok: false, error: { code: "empty_cart" } };
  const variants = await getVariantsByIds(client, cart.items.map((i) => i.variantId), cart.currency ?? DEFAULT_CURRENCY, req.now);
  let coupon: Extract<ResolvedCoupon, { ok: true }> | null = null;
  if (req.couponCode) {
    const c = await resolveCoupon(client, req.couponCode, req.customerId, req.now);
    if (!c.ok) return { ok: false, error: { code: "coupon_invalid", reason: c.reason } };
    coupon = c;
  }
  const result = createOrder({
    id: "quote",
    orderNumber: "quote",
    customerId: req.customerId,
    cart,
    lookup: lookupFrom(variants),
    billingAddress: { name: "quote", company: null, line1: "quote", line2: null, city: "quote", region: null, postalCode: null, countryCode: req.countryCode, vatId: null },
    shippingAddress: null,
    taxConfig: req.taxConfig,
    commerceEnabled: req.commerceEnabled,
    coupon,
    now: req.now,
  });
  if (!result.ok) return { ok: false, error: result.error };
  const o = result.order;
  return { ok: true, quote: { currency: o.currency, subtotalCents: o.subtotalCents, discountCents: o.discountCents, couponCode: o.couponCode, taxCents: o.taxCents, totalCents: o.totalCents, lines: o.items.map((l) => ({ productName: l.productName, quantity: l.quantity, unitPriceCents: l.unitPriceCents, taxRateBps: l.taxRateBps, discountCents: l.discountCents, taxCents: l.taxCents, totalCents: l.totalCents })) } };
}

const DAY_MS = 24 * 3_600_000;

/**
 * Fraud limits (C6). "First order": a customer who has never PAID for an order may not place one above the cap. "Daily": this order plus
 * every order the customer placed in the last 24 hours that is not failed or cancelled may not exceed the cap. Both are measured on the
 * order total (tax included) and use the application's clock (the order's own "pending" event), and both are off unless configured.
 */
async function exceedsSpendLimit(tx: Prisma.TransactionClient, customerId: string, totalCents: number, limits: CreateOrderRequest["limits"], now: Date): Promise<"first_order" | "daily" | null> {
  if (!limits || (limits.firstOrderCapCents === null && limits.dailySpendCapCents === null)) return null;
  if (limits.firstOrderCapCents !== null && totalCents > limits.firstOrderCapCents) {
    const paid = await tx.order.count({ where: { customerId, paymentStatus: { in: ["paid", "partially_refunded", "refunded"] } } });
    if (paid === 0) return "first_order";
  }
  if (limits.dailySpendCapCents !== null) {
    const since = new Date(now.getTime() - DAY_MS);
    const recent = await tx.order.aggregate({ _sum: { totalCents: true }, where: { customerId, status: { notIn: ["failed", "cancelled"] }, events: { some: { toStatus: "pending", createdAt: { gt: since } } } } });
    if ((recent._sum.totalCents ?? 0) + totalCents > limits.dailySpendCapCents) return "daily";
  }
  return null;
}

async function findByIdempotencyKey(db: Db, customerId: string, key: string): Promise<Order | null> {
  const row = await db.order.findUnique({ where: { customerId_idempotencyKey: { customerId, idempotencyKey: key } }, select: orderSelect });
  return row ? toDomainOrder(row) : null;
}

// ---------- status changes ----------

/**
 * Writes the difference between two versions of an order (status, payment/fulfilment state, placedAt) and the
 * status events the domain appended. Call inside a transaction that holds the order lock.
 */
export async function persistOrderChange(tx: Prisma.TransactionClient, before: Order, after: Order): Promise<void> {
  await tx.order.update({ where: { id: after.id }, data: { status: after.status, paymentStatus: after.paymentStatus, fulfilmentStatus: after.fulfilmentStatus, placedAt: after.placedAt } });
  // An order that ends without being paid gives its held keys back to the pool.
  if (after.status !== before.status && (after.status === "failed" || after.status === "cancelled")) {
    const held = await tx.licenceInventory.findMany({ where: { reservedForOrderItemId: { in: after.items.map((i) => i.id) }, status: "reserved" }, select: { id: true, reservedForOrderItemId: true } });
    if (held.length) {
      await tx.licenceInventory.updateMany({ where: { id: { in: held.map((k) => k.id) }, status: "reserved" }, data: { status: "available", reservedUntil: null, reservedForOrderItemId: null } });
      await recordReleases(tx, held, `order ${after.status}`, after.events.at(-1)?.actor ?? "system");
    }
  }
  const added = after.events.slice(before.events.length);
  if (added.length) await tx.orderStatusEvent.createMany({ data: added.map((e) => ({ orderId: after.id, fromStatus: e.from, toStatus: e.to, actor: e.actor, reason: e.reason, createdAt: e.at })) });
}

/** Moves an order along its state machine under a row lock and records the event. Refused moves throw TransitionError. */
export function transitionStoredOrder(client: PrismaClient, orderId: string, to: OrderStatus, actor: Actor, reason: string | null, now: Date): Promise<Order | null> {
  return inTransaction(client, async (tx) => {
    await lockOrder(tx, orderId);
    const row = await tx.order.findUnique({ where: { id: orderId }, select: orderSelect });
    if (!row) return null;
    const before = toDomainOrder(row);
    const after = transitionOrder(before, to, actor, reason, now);
    await persistOrderChange(tx, before, after);
    return after;
  });
}

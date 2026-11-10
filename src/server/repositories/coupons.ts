// Discount code persistence. The rules are in commerce/coupon.ts; this file loads a code, counts how often it has been used, and records a use.
//
// Concurrency: `resolveCouponForOrder` is called inside the order transaction and takes a row lock on the coupon (`SELECT ... FOR UPDATE`)
// before counting its uses, so two checkouts racing for the last use run one after the other: the second sees the first's redemption
// and is refused. A use counts while its order is live; a failed or cancelled order stops counting without any write.

import type { Db, Prisma } from "../db/prisma";
import { checkCouponUsable, normaliseCode, type CouponRefusal, type CouponRule } from "../commerce/coupon";
import type { CommerceVariant } from "../commerce/variant";

const DEAD_ORDER = ["failed", "cancelled"] as const;
const PAID = ["paid", "partially_refunded", "refunded"] as const;

export const couponSelect = {
  id: true, code: true, description: true, kind: true, percentBps: true, amountCents: true, currency: true, minSubtotalCents: true,
  publisherId: true, categoryId: true, startsAt: true, endsAt: true, maxRedemptions: true, maxPerCustomer: true, firstOrderOnly: true, active: true,
} satisfies Prisma.CouponSelect;
type CouponRow = Prisma.CouponGetPayload<{ select: typeof couponSelect }>;

export const toRule = (r: CouponRow): CouponRule => ({
  id: r.id, code: r.code, kind: r.kind, percentBps: r.percentBps, amountCents: r.amountCents, currency: r.currency, minSubtotalCents: r.minSubtotalCents,
  publisherId: r.publisherId, categoryId: r.categoryId, startsAt: r.startsAt, endsAt: r.endsAt, maxRedemptions: r.maxRedemptions, maxPerCustomer: r.maxPerCustomer,
  firstOrderOnly: r.firstOrderOnly, active: r.active,
});

export type ResolvedCoupon = { ok: true; rule: CouponRule; eligible: (v: CommerceVariant) => boolean } | { ok: false; reason: CouponRefusal };

/** Live uses of a coupon (all customers and this one), and how many paid orders the customer has. */
export async function couponUsage(db: Db, couponId: string, customerId: string) {
  const live = { order: { status: { notIn: [...DEAD_ORDER] } } } satisfies Prisma.CouponRedemptionWhereInput;
  const [total, byCustomer, customerPaidOrders, customerLiveFirstOrderOrders] = await Promise.all([
    db.couponRedemption.count({ where: { couponId, ...live } }),
    db.couponRedemption.count({ where: { couponId, customerId, ...live } }),
    db.order.count({ where: { customerId, paymentStatus: { in: [...PAID] } } }),
    // Across ALL first-order coupons: a different code does not start a second allowance. A redemption is classified by what its coupon
    // was WHEN the discount was granted (firstOrderSnapshot), so editing the coupon later neither frees nor reclassifies an order that is
    // already live. Rows recorded before that column existed (NULL) cannot be proven either way and keep the classification they always
    // had: the coupon's current flag. See docs/CHECKOUT.md.
    db.couponRedemption.count({ where: { customerId, ...live, OR: [{ firstOrderSnapshot: true }, { firstOrderSnapshot: null, coupon: { firstOrderOnly: true } }] } }),
  ]);
  return { total, byCustomer, customerPaidOrders, customerLiveFirstOrderOrders };
}

/**
 * Serialises coupon-using order creation PER CUSTOMER, whichever coupon rows are involved (a per-coupon lock cannot: two different
 * first-order codes are two rows). Transaction-scoped advisory lock, so it needs no row and no cleanup, and does not block foreign-key
 * checks or profile updates. LOCK ORDER, always: the customer's cart row (createOrderFromCart) -> this lock -> the coupon row. Nothing takes
 * them in another order (admin coupon edits lock the coupon row only; cancellation locks the order row only), so they cannot deadlock.
 * The cart row's own lock already serialises one customer's orders today (Cart_one_open_per_customer); this keeps the rule true if that changes.
 */
export const lockCustomerForCoupon = (tx: Pick<Prisma.TransactionClient, "$executeRaw">, customerId: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('first-order-coupon'), hashtext(${customerId}))`;

/**
 * Looks a code up and checks it is usable now by this customer. With `lock` (inside the order transaction) the coupon row is locked and then
 * READ AGAIN: what the first, unlocked read saw is only used to find the row. An administrator's edit that was in flight (a code
 * deactivated, a percentage, limit, window, scope or first-order flag changed, the code deleted) has committed by the time the lock is granted,
 * and every decision below uses those authoritative values (the database runs read committed, so the second read sees them). A coupon that
 * is gone, or whose code no longer matches what the customer typed, is simply "not found". The basket checks (minimum, scope, currency)
 * happen in the domain's createOrder with the returned `eligible` predicate and the returned rule.
 */
export async function resolveCoupon(db: Db, rawCode: unknown, customerId: string, now: Date, opts: { lock?: boolean } = {}): Promise<ResolvedCoupon> {
  const code = normaliseCode(rawCode);
  if (!code) return { ok: false, reason: "not_found" };
  let row = await db.coupon.findUnique({ where: { code }, select: couponSelect });
  if (!row) return { ok: false, reason: "not_found" };
  if (opts.lock) {
    const tx = db as Prisma.TransactionClient;
    await lockCustomerForCoupon(tx, customerId); // before the coupon row: see the lock order on lockCustomerForCoupon
    await tx.$queryRaw`SELECT id FROM "Coupon" WHERE id = ${row.id} FOR UPDATE`;
    row = await tx.coupon.findUnique({ where: { id: row.id }, select: couponSelect });
    if (!row || row.code !== code) return { ok: false, reason: "not_found" };
  }
  const rule = toRule(row);
  const refusal = checkCouponUsable(rule, await couponUsage(db, row.id, customerId), now);
  if (refusal) return { ok: false, reason: refusal };
  if (!rule.publisherId && !rule.categoryId) return { ok: true, rule, eligible: () => true };
  const families = await db.productFamily.findMany({ where: { ...(rule.publisherId ? { publisherId: rule.publisherId } : {}), ...(rule.categoryId ? { categoryId: rule.categoryId } : {}) }, select: { id: true } });
  const ids = new Set(families.map((f) => f.id));
  return { ok: true, rule, eligible: (v) => ids.has(v.familyId) };
}

/** Records the use, in the order's transaction. */
export async function recordRedemption(tx: Prisma.TransactionClient, input: { couponId: string; code: string; orderId: string; customerId: string; discountCents: number; currency: string; /** The coupon's firstOrderOnly flag as read under the lock: kept, so a later edit cannot change what this discount was. */ firstOrderOnly: boolean; now: Date }): Promise<void> {
  await tx.couponRedemption.create({ data: { couponId: input.couponId, code: input.code, orderId: input.orderId, customerId: input.customerId, discountCents: input.discountCents, currency: input.currency, firstOrderSnapshot: input.firstOrderOnly, createdAt: input.now } });
}

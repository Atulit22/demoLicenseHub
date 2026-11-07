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
  const [total, byCustomer, customerPaidOrders] = await Promise.all([
    db.couponRedemption.count({ where: { couponId, ...live } }),
    db.couponRedemption.count({ where: { couponId, customerId, ...live } }),
    db.order.count({ where: { customerId, paymentStatus: { in: [...PAID] } } }),
  ]);
  return { total, byCustomer, customerPaidOrders };
}

/**
 * Looks a code up and checks it is usable now by this customer. With `lock` (inside the order transaction) the coupon row is locked first.
 * The basket checks (minimum, scope, currency) happen in the domain's createOrder with the returned `eligible` predicate.
 */
export async function resolveCoupon(db: Db, rawCode: unknown, customerId: string, now: Date, opts: { lock?: boolean } = {}): Promise<ResolvedCoupon> {
  const code = normaliseCode(rawCode);
  if (!code) return { ok: false, reason: "not_found" };
  const row = await db.coupon.findUnique({ where: { code }, select: couponSelect });
  if (!row) return { ok: false, reason: "not_found" };
  if (opts.lock) await (db as Prisma.TransactionClient).$queryRaw`SELECT id FROM "Coupon" WHERE id = ${row.id} FOR UPDATE`;
  const rule = toRule(row);
  const refusal = checkCouponUsable(rule, await couponUsage(db, row.id, customerId), now);
  if (refusal) return { ok: false, reason: refusal };
  if (!rule.publisherId && !rule.categoryId) return { ok: true, rule, eligible: () => true };
  const families = await db.productFamily.findMany({ where: { ...(rule.publisherId ? { publisherId: rule.publisherId } : {}), ...(rule.categoryId ? { categoryId: rule.categoryId } : {}) }, select: { id: true } });
  const ids = new Set(families.map((f) => f.id));
  return { ok: true, rule, eligible: (v) => ids.has(v.familyId) };
}

/** Records the use, in the order's transaction. */
export async function recordRedemption(tx: Prisma.TransactionClient, input: { couponId: string; code: string; orderId: string; customerId: string; discountCents: number; currency: string; now: Date }): Promise<void> {
  await tx.couponRedemption.create({ data: { couponId: input.couponId, code: input.code, orderId: input.orderId, customerId: input.customerId, discountCents: input.discountCents, currency: input.currency, createdAt: input.now } });
}

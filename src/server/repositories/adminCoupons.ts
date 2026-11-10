// Discount code administration: list, read, create, change, delete. Every write runs in one transaction with its audit record. A code that has
// been used cannot be deleted (its redemptions are part of order history) and its kind and amount cannot be changed (orders already carry
// what it took off); it can be deactivated, have its dates or limits changed, or be described differently.

import type { Db, PrismaClient } from "../db/prisma";
import { inTransaction, isUniqueViolation, Prisma } from "../db/prisma";
import { diffFields } from "../admin/audit";
import { paged, skipTake, type Paged, type PageRequest } from "../admin/paging";
import { AdminRuleError } from "../admin/rules";
import { normaliseCode, type CouponKind } from "../commerce/coupon";
import { isRecord, fail, ok, type Result } from "../commerce/validation";
import { appendAudit, type AuditActor } from "./adminAudit";

const DEAD_ORDER = ["failed", "cancelled"] as const;

// ---------- input ----------

export interface CouponInput {
  code: string;
  description: string | null;
  kind: CouponKind;
  percentBps: number | null;
  amountCents: number | null;
  currency: string | null;
  minSubtotalCents: number | null;
  publisherId: string | null;
  categoryId: string | null;
  startsAt: Date | null;
  endsAt: Date | null;
  maxRedemptions: number | null;
  maxPerCustomer: number | null;
  firstOrderOnly: boolean;
  active: boolean;
}
export type CouponPatch = Partial<Omit<CouponInput, "code">>;

const KEYS = ["code", "description", "kind", "percentBps", "amountCents", "currency", "minSubtotalCents", "publisherId", "categoryId", "startsAt", "endsAt", "maxRedemptions", "maxPerCustomer", "firstOrderOnly", "active"] as const;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/;

function intOrNull(v: unknown, key: string, errors: string[], min: number, max: number): number | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) {
    errors.push(`${key} must be a whole number from ${min} to ${max}`);
    return undefined;
  }
  return v;
}
function dateOrNull(v: unknown, key: string, errors: string[]): Date | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  const d = typeof v === "string" ? new Date(v) : null;
  if (!d || Number.isNaN(d.getTime())) {
    errors.push(`${key} must be a date-time (ISO 8601)`);
    return undefined;
  }
  return d;
}
function idOrNull(v: unknown, key: string, errors: string[]): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  if (typeof v !== "string" || !ID_RE.test(v)) {
    errors.push(`${key} is not a valid id`);
    return undefined;
  }
  return v;
}

/** Strict body parsing. On create every amount rule is checked; on update only the fields sent are parsed, and the merged row is checked later. */
export function parseCoupon(body: unknown, mode: "create" | "update"): Result<CouponInput | CouponPatch> {
  if (!isRecord(body)) return fail("body must be a JSON object");
  const errors: string[] = [];
  for (const k of Object.keys(body)) if (!(KEYS as readonly string[]).includes(k) || (mode === "update" && k === "code")) errors.push(`unknown field: ${k}`);
  const out: Record<string, unknown> = {};
  if (mode === "create") {
    const code = normaliseCode(body.code);
    if (!code) errors.push("code must be 3 to 40 characters: letters, digits, - or _");
    out.code = code;
  }
  if (body.description !== undefined) {
    if (body.description !== null && (typeof body.description !== "string" || body.description.length > 300)) errors.push("description must be text of at most 300 characters");
    else out.description = typeof body.description === "string" && body.description.trim() ? body.description.trim() : null;
  }
  if (body.kind !== undefined) {
    if (body.kind !== "percent" && body.kind !== "fixed") errors.push("kind must be percent or fixed");
    else out.kind = body.kind;
  }
  const set = (k: string, v: unknown) => { if (v !== undefined) out[k] = v; };
  set("percentBps", intOrNull(body.percentBps, "percentBps", errors, 1, 9000));
  set("amountCents", intOrNull(body.amountCents, "amountCents", errors, 1, 100_000_000));
  if (body.currency !== undefined) {
    if (body.currency === null || body.currency === "") out.currency = null;
    else if (typeof body.currency !== "string" || !/^[A-Z]{3}$/.test(body.currency)) errors.push("currency must be a three-letter code");
    else out.currency = body.currency;
  }
  set("minSubtotalCents", intOrNull(body.minSubtotalCents, "minSubtotalCents", errors, 0, 100_000_000));
  set("maxRedemptions", intOrNull(body.maxRedemptions, "maxRedemptions", errors, 1, 10_000_000));
  set("maxPerCustomer", intOrNull(body.maxPerCustomer, "maxPerCustomer", errors, 1, 1000));
  set("publisherId", idOrNull(body.publisherId, "publisherId", errors));
  set("categoryId", idOrNull(body.categoryId, "categoryId", errors));
  set("startsAt", dateOrNull(body.startsAt, "startsAt", errors));
  set("endsAt", dateOrNull(body.endsAt, "endsAt", errors));
  for (const k of ["firstOrderOnly", "active"] as const) {
    if (body[k] === undefined) continue;
    if (typeof body[k] !== "boolean") errors.push(`${k} must be true or false`);
    else out[k] = body[k];
  }
  if (mode === "create") {
    if (!out.kind) errors.push("kind is required");
    out.description ??= null; out.percentBps ??= null; out.amountCents ??= null; out.currency ??= null; out.minSubtotalCents ??= null;
    out.publisherId ??= null; out.categoryId ??= null; out.startsAt ??= null; out.endsAt ??= null; out.maxRedemptions ??= null; out.maxPerCustomer ??= null;
    out.firstOrderOnly ??= false; out.active ??= true;
    if (errors.length === 0) errors.push(...shapeErrors(out as unknown as CouponInput));
  } else if (Object.keys(out).length === 0 && errors.length === 0) errors.push("nothing to change");
  return errors.length ? fail(...errors) : ok(out as CouponInput | CouponPatch);
}

/** The rules the database also enforces, in words an administrator can act on. */
export function shapeErrors(c: Pick<CouponInput, "kind" | "percentBps" | "amountCents" | "currency" | "startsAt" | "endsAt">): string[] {
  const e: string[] = [];
  if (c.kind === "percent") {
    if (c.percentBps === null) e.push("A percentage code needs a percentage (0.01% to 90%).");
    if (c.amountCents !== null || c.currency !== null) e.push("A percentage code cannot also have a fixed amount or currency.");
  } else {
    if (c.amountCents === null || c.currency === null) e.push("A fixed-amount code needs an amount and a currency.");
    if (c.percentBps !== null) e.push("A fixed-amount code cannot also have a percentage.");
  }
  if (c.startsAt && c.endsAt && c.startsAt >= c.endsAt) e.push("The end must be after the start.");
  return e;
}

// ---------- reads ----------

export interface CouponRow {
  id: string;
  code: string;
  description: string | null;
  kind: CouponKind;
  percentBps: number | null;
  amountCents: number | null;
  currency: string | null;
  minSubtotalCents: number | null;
  publisher: { id: string; name: string } | null;
  category: { id: string; name: string } | null;
  startsAt: Date | null;
  endsAt: Date | null;
  maxRedemptions: number | null;
  maxPerCustomer: number | null;
  firstOrderOnly: boolean;
  active: boolean;
  uses: number;
  discountGivenCents: number;
  createdAt: Date;
  updatedAt: Date;
}

const rowSelect = {
  id: true, code: true, description: true, kind: true, percentBps: true, amountCents: true, currency: true, minSubtotalCents: true,
  publisher: { select: { id: true, name: true } }, category: { select: { id: true, name: true } }, startsAt: true, endsAt: true,
  maxRedemptions: true, maxPerCustomer: true, firstOrderOnly: true, active: true, createdAt: true, updatedAt: true,
} satisfies Prisma.CouponSelect;

async function usageFor(db: Db, ids: string[]): Promise<Map<string, { uses: number; cents: number }>> {
  if (!ids.length) return new Map();
  const g = await db.couponRedemption.groupBy({ by: ["couponId"], where: { couponId: { in: ids }, order: { status: { notIn: [...DEAD_ORDER] } } }, _count: { _all: true }, _sum: { discountCents: true } });
  return new Map(g.map((r) => [r.couponId, { uses: r._count._all, cents: r._sum.discountCents ?? 0 }]));
}

export type CouponStateFilter = "active" | "inactive" | "expired" | "scheduled";

export async function listCoupons(db: Db, f: { q?: string; state?: CouponStateFilter }, page: PageRequest, now: Date): Promise<Paged<CouponRow>> {
  const and: Prisma.CouponWhereInput[] = [];
  if (f.q) and.push({ OR: [{ code: { contains: f.q.toUpperCase() } }, { description: { contains: f.q, mode: "insensitive" } }] });
  if (f.state === "active") and.push({ active: true, OR: [{ startsAt: null }, { startsAt: { lte: now } }] }, { OR: [{ endsAt: null }, { endsAt: { gt: now } }] });
  if (f.state === "inactive") and.push({ active: false });
  if (f.state === "expired") and.push({ endsAt: { lte: now } });
  if (f.state === "scheduled") and.push({ startsAt: { gt: now } });
  const where: Prisma.CouponWhereInput = and.length ? { AND: and } : {};
  const [rows, total] = await Promise.all([db.coupon.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "asc" }], ...skipTake(page), select: rowSelect }), db.coupon.count({ where })]);
  const usage = await usageFor(db, rows.map((r) => r.id));
  return paged(rows.map((r) => ({ ...r, uses: usage.get(r.id)?.uses ?? 0, discountGivenCents: usage.get(r.id)?.cents ?? 0 })), total, page);
}

export interface CouponDetail extends CouponRow {
  recent: { orderId: string; orderNumber: string; customerEmail: string; discountCents: number; currency: string; orderStatus: string; createdAt: Date }[];
}

export async function getCoupon(db: Db, id: string): Promise<CouponDetail | null> {
  const row = await db.coupon.findUnique({ where: { id }, select: rowSelect });
  if (!row) return null;
  const [usage, recent] = await Promise.all([
    usageFor(db, [id]),
    db.couponRedemption.findMany({ where: { couponId: id }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: 25, select: { orderId: true, discountCents: true, currency: true, createdAt: true, order: { select: { orderNumber: true, status: true, customer: { select: { email: true } } } } } }),
  ]);
  return {
    ...row, uses: usage.get(id)?.uses ?? 0, discountGivenCents: usage.get(id)?.cents ?? 0,
    recent: recent.map((r) => ({ orderId: r.orderId, orderNumber: r.order.orderNumber, customerEmail: r.order.customer.email, discountCents: r.discountCents, currency: r.currency, orderStatus: r.order.status, createdAt: r.createdAt })),
  };
}

// ---------- writes ----------

const notFound = () => new AdminRuleError("not_found", "The discount code was not found.");

async function checkScope(tx: Prisma.TransactionClient, publisherId: string | null | undefined, categoryId: string | null | undefined) {
  if (publisherId && !(await tx.publisher.findUnique({ where: { id: publisherId }, select: { id: true } }))) throw new AdminRuleError("not_found", "The publisher was not found.");
  if (categoryId && !(await tx.category.findUnique({ where: { id: categoryId }, select: { id: true } }))) throw new AdminRuleError("not_found", "The category was not found.");
}

const auditView = (c: Partial<CouponInput>) => Object.fromEntries(Object.entries(c).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v]));

export async function createCoupon(client: PrismaClient, actor: AuditActor, input: CouponInput): Promise<{ id: string; code: string }> {
  try {
    return await inTransaction(client, async (tx) => {
      await checkScope(tx, input.publisherId, input.categoryId);
      const row = await tx.coupon.create({ data: input, select: { id: true, code: true } });
      await appendAudit(tx, actor, { action: "coupon.create", entityType: "Coupon", entityId: row.id, metadata: auditView(input) });
      return row;
    });
  } catch (e) {
    if (isUniqueViolation(e, "code")) throw new AdminRuleError("conflict", "That code already exists.");
    throw e;
  }
}

export function updateCoupon(client: PrismaClient, actor: AuditActor, id: string, patch: CouponPatch): Promise<{ id: string; changed: boolean }> {
  return inTransaction(client, async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Coupon" WHERE id = ${id} FOR UPDATE`;
    const cur = await tx.coupon.findUnique({ where: { id }, select: { kind: true, percentBps: true, amountCents: true, currency: true, minSubtotalCents: true, publisherId: true, categoryId: true, startsAt: true, endsAt: true, maxRedemptions: true, maxPerCustomer: true, firstOrderOnly: true, active: true, description: true, _count: { select: { redemptions: true } } } });
    if (!cur) throw notFound();
    const used = cur._count.redemptions > 0;
    const pricing = ["kind", "percentBps", "amountCents", "currency"] as const;
    if (used && pricing.some((k) => patch[k] !== undefined && patch[k] !== cur[k])) throw new AdminRuleError("in_use", "This code has been used, so what it takes off cannot change. Deactivate it and create a new code instead.");
    const merged = { ...cur, ...patch };
    const problems = shapeErrors(merged);
    if (problems.length) throw new AdminRuleError("conflict", problems.join(" "));
    await checkScope(tx, patch.publisherId, patch.categoryId);
    const diff = diffFields(auditView(cur as Partial<CouponInput>), auditView(patch), Object.keys(patch));
    if (Object.keys(diff).length === 0) return { id, changed: false };
    await tx.coupon.update({ where: { id }, data: patch, select: { id: true } });
    await appendAudit(tx, actor, { action: "coupon.update", entityType: "Coupon", entityId: id, metadata: { changes: diff } });
    return { id, changed: true };
  });
}

export function deleteCoupon(client: PrismaClient, actor: AuditActor, id: string): Promise<{ id: string; deleted: true }> {
  return inTransaction(client, async (tx) => {
    // Lock first (as updateCoupon does, and in the same place in the lock order: the coupon row alone), then count: an order that is placing
    // this code either finished before this runs (and the code is kept) or waits for it and is then told the code does not exist.
    await tx.$queryRaw`SELECT id FROM "Coupon" WHERE id = ${id} FOR UPDATE`;
    const cur = await tx.coupon.findUnique({ where: { id }, select: { code: true, _count: { select: { redemptions: true } } } });
    if (!cur) throw notFound();
    if (cur._count.redemptions > 0) throw new AdminRuleError("in_use", "This code has been used on orders, so it is kept for their history. Deactivate it instead.");
    await tx.coupon.delete({ where: { id } });
    await appendAudit(tx, actor, { action: "coupon.delete", entityType: "Coupon", entityId: id, metadata: { code: cur.code } });
    return { id, deleted: true };
  });
}

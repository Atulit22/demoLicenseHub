// Sales reporting. Figures come only from stored order, payment and refund rows; nothing is estimated.
//
// A sale is dated by the moment its payment was confirmed (the order's first status event to "paid"), not by when the order was created, so
// an abandoned order never counts and a slow payment lands on the day the money arrived. Refunds are dated by when the provider confirmed them
// (Refund.completedAt, status succeeded). Amounts are per currency and never mixed.

import type { Db } from "../db/prisma";
import { Prisma } from "../db/prisma";

export interface ReportRange {
  /** Inclusive start (UTC instant). */
  from: Date;
  /** Exclusive end (UTC instant). */
  to: Date;
}

export interface CurrencySummary {
  currency: string;
  orders: number;
  units: number;
  grossCents: number;
  discountCents: number;
  taxCents: number;
  refundedCents: number;
  /** gross - refunds */
  netCents: number;
  /** gross / orders, rounded down; 0 with no orders */
  averageOrderCents: number;
}

export interface DayRow {
  day: string; // YYYY-MM-DD (UTC)
  currency: string;
  orders: number;
  grossCents: number;
  refundedCents: number;
}

export interface ProductRow {
  productName: string;
  variantLabel: string | null;
  currency: string;
  units: number;
  revenueCents: number;
}

export interface SalesReport {
  range: ReportRange;
  summary: CurrencySummary[];
  days: DayRow[];
  topProducts: ProductRow[];
  newCustomers: number;
}

/** Paid orders in range: (order id, the time it was first paid). */
const paidInRange = (r: ReportRange) => Prisma.sql`
  SELECT e."orderId" AS id, MIN(e."createdAt") AS paid_at
  FROM "OrderStatusEvent" e
  WHERE e."toStatus" = 'paid'
  GROUP BY e."orderId"
  HAVING MIN(e."createdAt") >= ${r.from} AND MIN(e."createdAt") < ${r.to}`;

export async function salesReport(db: Db, r: ReportRange): Promise<SalesReport> {
  const [sales, units, refunds, days, refundDays, top, newCustomers] = await Promise.all([
    db.$queryRaw<{ currency: string; orders: number; gross: bigint | null; discount: bigint | null; tax: bigint | null }[]>`
      WITH p AS (${paidInRange(r)})
      SELECT o.currency, COUNT(*)::int AS orders, SUM(o."totalCents")::bigint AS gross, SUM(o."discountCents")::bigint AS discount, SUM(o."taxCents")::bigint AS tax
      FROM p JOIN "Order" o ON o.id = p.id GROUP BY o.currency ORDER BY o.currency`,
    db.$queryRaw<{ currency: string; units: bigint | null }[]>`
      WITH p AS (${paidInRange(r)})
      SELECT o.currency, SUM(i.quantity)::bigint AS units FROM p JOIN "Order" o ON o.id = p.id JOIN "OrderItem" i ON i."orderId" = o.id GROUP BY o.currency`,
    db.$queryRaw<{ currency: string; refunded: bigint | null }[]>`
      SELECT currency, SUM("amountCents")::bigint AS refunded FROM "Refund" WHERE status = 'succeeded' AND "completedAt" >= ${r.from} AND "completedAt" < ${r.to} GROUP BY currency`,
    db.$queryRaw<{ day: string; currency: string; orders: number; gross: bigint | null }[]>`
      WITH p AS (${paidInRange(r)})
      SELECT to_char(p.paid_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, o.currency, COUNT(*)::int AS orders, SUM(o."totalCents")::bigint AS gross
      FROM p JOIN "Order" o ON o.id = p.id GROUP BY 1, 2 ORDER BY 1, 2`,
    db.$queryRaw<{ day: string; currency: string; refunded: bigint | null }[]>`
      SELECT to_char("completedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, currency, SUM("amountCents")::bigint AS refunded
      FROM "Refund" WHERE status = 'succeeded' AND "completedAt" >= ${r.from} AND "completedAt" < ${r.to} GROUP BY 1, 2`,
    db.$queryRaw<{ productName: string; variantLabel: string | null; currency: string; units: bigint; revenue: bigint }[]>`
      WITH p AS (${paidInRange(r)})
      SELECT i."productName" AS "productName", i."variantLabel" AS "variantLabel", o.currency, SUM(i.quantity)::bigint AS units, SUM(i."totalCents")::bigint AS revenue
      FROM p JOIN "Order" o ON o.id = p.id JOIN "OrderItem" i ON i."orderId" = o.id
      GROUP BY 1, 2, 3 ORDER BY revenue DESC, units DESC, 1 LIMIT 20`,
    db.customer.count({ where: { createdAt: { gte: r.from, lt: r.to } } }),
  ]);
  const n = (v: bigint | number | null | undefined) => Number(v ?? 0);
  const currencies = [...new Set([...sales.map((s) => s.currency), ...refunds.map((x) => x.currency)])].sort();
  const summary = currencies.map((currency): CurrencySummary => {
    const s = sales.find((x) => x.currency === currency);
    const gross = n(s?.gross);
    const orders = s?.orders ?? 0;
    const refunded = n(refunds.find((x) => x.currency === currency)?.refunded);
    return { currency, orders, units: n(units.find((x) => x.currency === currency)?.units), grossCents: gross, discountCents: n(s?.discount), taxCents: n(s?.tax), refundedCents: refunded, netCents: gross - refunded, averageOrderCents: orders ? Math.floor(gross / orders) : 0 };
  });
  const dayMap = new Map<string, DayRow>();
  for (const d of days) dayMap.set(`${d.day}|${d.currency}`, { day: d.day, currency: d.currency, orders: d.orders, grossCents: n(d.gross), refundedCents: 0 });
  for (const d of refundDays) {
    const k = `${d.day}|${d.currency}`;
    const row = dayMap.get(k) ?? { day: d.day, currency: d.currency, orders: 0, grossCents: 0, refundedCents: 0 };
    row.refundedCents = n(d.refunded);
    dayMap.set(k, row);
  }
  return {
    range: r,
    summary,
    days: [...dayMap.values()].sort((a, b) => a.day.localeCompare(b.day) || a.currency.localeCompare(b.currency)),
    topProducts: top.map((t) => ({ productName: t.productName, variantLabel: t.variantLabel, currency: t.currency, units: n(t.units), revenueCents: n(t.revenue) })),
    newCustomers,
  };
}

/** One CSV row per paid order in range (at most 50 000), for accounting. Quoted per RFC 4180; formula-leading cells are neutralised. */
export async function salesCsv(db: Db, r: ReportRange): Promise<string> {
  const rows = await db.$queryRaw<{ paid_at: Date; orderNumber: string; email: string; country: string | null; currency: string; subtotal: number; discount: number; tax: number; total: number; coupon: string | null; invoice: string | null; refunded: bigint | null; status: string }[]>`
    WITH p AS (${paidInRange(r)})
    SELECT p.paid_at, o."orderNumber" AS "orderNumber", c.email, o."billingAddress"->>'countryCode' AS country, o.currency, o."subtotalCents" AS subtotal, o."discountCents" AS discount,
           o."taxCents" AS tax, o."totalCents" AS total, o."couponCode" AS coupon, inv.number AS invoice, o.status,
           (SELECT SUM(rf."amountCents") FROM "Refund" rf WHERE rf."orderId" = o.id AND rf.status = 'succeeded')::bigint AS refunded
    FROM p JOIN "Order" o ON o.id = p.id JOIN "Customer" c ON c.id = o."customerId" LEFT JOIN "Invoice" inv ON inv."orderId" = o.id
    ORDER BY p.paid_at, o."orderNumber" LIMIT 50000`;
  const cents = (v: number | bigint | null) => {
    const x = Number(v ?? 0);
    return `${x < 0 ? "-" : ""}${Math.trunc(Math.abs(x) / 100)}.${String(Math.abs(x) % 100).padStart(2, "0")}`;
  };
  const cell = (v: string) => {
    const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const header = ["paid_at_utc", "order", "invoice", "customer_email", "billing_country", "currency", "subtotal", "discount", "coupon", "tax", "total", "refunded", "order_status"];
  const lines = rows.map((x) => [x.paid_at.toISOString(), x.orderNumber, x.invoice ?? "", x.email, x.country ?? "", x.currency, cents(x.subtotal), cents(x.discount), x.coupon ?? "", cents(x.tax), cents(x.total), cents(x.refunded), x.status].map((v) => cell(String(v))).join(","));
  return [header.join(","), ...lines].join("\r\n") + "\r\n";
}

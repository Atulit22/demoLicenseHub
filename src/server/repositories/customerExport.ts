// Customer data export (roadmap T7, mechanics only): everything LicenseHub holds ABOUT the signed-in customer, as one JSON document.
//
// Every query is scoped to the customer's own id and uses an explicit `select`, so nothing outside this list can leak in by a schema change.
// Deliberately NOT included:
//   - licence keys in plaintext: a key stays behind the audited, rate-limited reveal (one key per request, logged). The export lists the
//     customer's licences (product, order, dates, status) without the key itself;
//   - secrets and credentials: password hash, session and token hashes, the consent IP hash;
//   - staff-only content: internal support notes, the actor/administrator behind order status changes and refunds, refund reasons written by
//     staff, provider ids (payment provider references), idempotency keys.
// Account DELETION is not here: what must be retained (orders, invoices) is a legal decision (docs/NEXT_DEVELOPMENT_PHASES.md, B5 / T7).

import type { Db } from "../db/prisma";

export const EXPORT_FORMAT_VERSION = 1;

export async function exportCustomerData(db: Db, customerId: string, now: Date) {
  const customer = await db.customer.findUnique({
    where: { id: customerId },
    select: { id: true, email: true, emailVerifiedAt: true, passwordChangedAt: true, name: true, phone: true, countryCode: true, status: true, createdAt: true, updatedAt: true },
  });
  if (!customer) return null;
  const own = { customerId };
  const [addresses, orders, tickets, sessions, licenceAccess] = await Promise.all([
    db.address.findMany({ where: own, orderBy: { createdAt: "asc" }, select: { kind: true, isDefault: true, name: true, company: true, line1: true, line2: true, city: true, region: true, postalCode: true, countryCode: true, vatId: true, phone: true, createdAt: true, updatedAt: true } }),
    db.order.findMany({
      where: own,
      orderBy: { createdAt: "asc" },
      select: {
        orderNumber: true, status: true, paymentStatus: true, fulfilmentStatus: true, currency: true,
        subtotalCents: true, discountCents: true, taxCents: true, totalCents: true, taxBasis: true, billingAddress: true, shippingAddress: true,
        couponCode: true, termsVersion: true, termsAcceptedAt: true, withdrawalAckVersion: true, withdrawalAckAt: true, placedAt: true, createdAt: true,
        items: {
          orderBy: { id: "asc" },
          select: {
            productName: true, variantLabel: true, publisherName: true, sku: true, quantity: true, unitPriceCents: true, taxRateBps: true, discountCents: true, taxCents: true, totalCents: true,
            assignments: { orderBy: { assignedAt: "asc" }, select: { assignedAt: true, deliveredAt: true, revokedAt: true, inventory: { select: { status: true } } } },
          },
        },
        events: { orderBy: { createdAt: "asc" }, select: { fromStatus: true, toStatus: true, createdAt: true } },
        payments: { orderBy: { createdAt: "asc" }, select: { provider: true, amountCents: true, currency: true, status: true, createdAt: true } },
        refunds: { orderBy: { createdAt: "asc" }, select: { amountCents: true, currency: true, status: true, createdAt: true, completedAt: true } },
        invoice: { select: { number: true, issuedAt: true } },
        couponRedemption: { select: { code: true, discountCents: true, currency: true, createdAt: true } },
      },
    }),
    db.supportTicket.findMany({
      where: own,
      orderBy: { createdAt: "asc" },
      select: {
        number: true, subject: true, category: true, status: true, createdAt: true, lastActivityAt: true, order: { select: { orderNumber: true } },
        messages: { where: { internal: false }, orderBy: { createdAt: "asc" }, select: { author: true, authorName: true, body: true, createdAt: true } },
        refundRequest: { select: { reason: true, status: true, decisionNote: true, decidedAt: true, createdAt: true } },
        licenceReport: { select: { status: true, decisionNote: true, decidedAt: true, createdAt: true } },
      },
    }),
    db.authSession.findMany({ where: own, orderBy: { createdAt: "asc" }, select: { createdAt: true, lastUsedAt: true, expiresAt: true, revokedAt: true, userAgent: true } }),
    db.licenceAccessLog.findMany({ where: own, orderBy: { createdAt: "asc" }, select: { action: true, createdAt: true, orderId: true } }),
  ]);
  const orderNumbers = new Map<string, string>();
  if (licenceAccess.some((l) => l.orderId)) {
    for (const o of await db.order.findMany({ where: { customerId, id: { in: licenceAccess.map((l) => l.orderId).filter((x): x is string => Boolean(x)) } }, select: { id: true, orderNumber: true } })) orderNumbers.set(o.id, o.orderNumber);
  }
  return {
    format: "licensehub-customer-export",
    version: EXPORT_FORMAT_VERSION,
    generatedAt: now.toISOString(),
    notIncluded: [
      "licence keys (reveal each one in your account: Orders > the order > Show key)",
      "password and security tokens (only stored in a form that cannot be read back)",
      "internal staff notes",
    ],
    customer,
    addresses,
    orders: orders.map(({ items, ...o }) => ({
      ...o,
      items: items.map(({ assignments, ...i }) => ({ ...i, licences: assignments.map((a) => ({ status: a.revokedAt ? "withdrawn" : a.inventory.status, assignedAt: a.assignedAt, revealedAt: a.deliveredAt, withdrawnAt: a.revokedAt })) })),
    })),
    supportTickets: tickets.map(({ order, ...t }) => ({ ...t, orderNumber: order?.orderNumber ?? null })),
    sessions,
    // own-order references only: an id that is not one of the customer's orders (a refused attempt) is not resolved
    licenceAccess: licenceAccess.map((l) => ({ action: l.action, at: l.createdAt, orderNumber: l.orderId ? (orderNumbers.get(l.orderId) ?? null) : null })),
  };
}

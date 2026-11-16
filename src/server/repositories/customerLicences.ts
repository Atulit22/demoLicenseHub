// What a customer may see of the licences on their OWN orders.
//
//   list    never contains a key, a ciphertext or a fingerprint: only which item, which licence id, its state.
//   reveal  the one deliberate action that returns a key. It is owner-only, records a LicenceAccessLog row BEFORE the key
//           is decrypted (so a failed write means no key leaves), and marks the licence delivered with the existing
//           markLicenceDelivered logic (that one key only) the first time it is shown. A request for anything that is not the caller's own licence
//           gets the same "not found" as one that does not exist, and the refusal is recorded too.
//
// A refunded, cancelled or failed order shows and reveals nothing: the customer no longer holds that licence. (A partial refund
// keeps access; which units were refunded is not recorded, so withdrawing one of them needs an explicit revoke.)
//
// The key exists in plaintext only inside this function and in the one response built from its result. It is never logged.

import { decryptSecret } from "../commerce/security";
import type { Db, PrismaClient } from "../db/prisma";
import { log } from "../logger";
import { markLicenceDelivered } from "./licences";

/** Order states in which the customer no longer holds the licences. */
const NOT_HELD = ["refunded", "cancelled", "failed"] as const;

export interface LicenceItemView {
  orderItemId: string;
  productName: string;
  variantLabel: string | null;
  /** `report`: a problem the customer already reported on this key and is still open (its ticket number), otherwise null. */
  /** `expiresAt`: the end of the licence term as the SUPPLIER confirmed it (a UTC instant), or null when none is recorded. Never an estimate. */
  licences: { id: string; status: "assigned" | "delivered"; deliveredAt: Date | null; expiresAt: Date | null; report: { ticketNumber: string } | null }[];
}

export interface OrderLicences {
  orderId: string;
  orderNumber: string;
  fulfilmentStatus: string;
  items: LicenceItemView[];
}

/** The licences on one of the customer's orders; null when the order is not theirs (or does not exist). */
export async function listLicencesForCustomerOrder(db: Db, customerId: string, orderId: string): Promise<OrderLicences | null> {
  const order = await db.order.findFirst({
    where: { id: orderId, customerId },
    select: {
      id: true,
      orderNumber: true,
      fulfilmentStatus: true,
      status: true,
      items: {
        orderBy: { id: "asc" },
        select: { id: true, productName: true, variantLabel: true, assignments: { where: { revokedAt: null, inventory: { status: { in: ["assigned", "delivered"] } } }, orderBy: { assignedAt: "asc" }, select: { id: true, deliveredAt: true, inventory: { select: { status: true, expiresAt: true } }, reports: { where: { status: "open" }, take: 1, select: { ticket: { select: { number: true } } } } } } },
      },
    },
  });
  if (!order) return null;
  return {
    orderId: order.id,
    orderNumber: order.orderNumber,
    fulfilmentStatus: order.fulfilmentStatus,
    items: order.items.map((i) => ({
      orderItemId: i.id,
      productName: i.productName,
      variantLabel: i.variantLabel,
      licences: (NOT_HELD as readonly string[]).includes(order.status) ? [] : i.assignments.map((l) => ({ id: l.id, status: l.inventory.status as "assigned" | "delivered", deliveredAt: l.deliveredAt, expiresAt: l.inventory.expiresAt, report: l.reports[0] ? { ticketNumber: l.reports[0].ticket.number } : null })),
    })),
  };
}

export type RevealOutcome = { ok: true; licenceKey: string; firstReveal: boolean } | { ok: false; code: "not_found" };

const SAFE_REF = /^[A-Za-z0-9_-]{1,64}$/;

export async function revealLicence(client: PrismaClient, input: { customerId: string; orderId: string; assignmentId: string; encryptionKey: Buffer; now: Date }): Promise<RevealOutcome> {
  const { customerId, orderId, assignmentId } = input;
  const assignment = await client.licenceAssignment.findFirst({
    where: { id: assignmentId, revokedAt: null, orderItem: { orderId, order: { customerId, status: { notIn: [...NOT_HELD] } } } },
    select: { inventoryId: true, inventory: { select: { status: true, keyCiphertext: true } } },
  });
  if (!assignment || (assignment.inventory.status !== "assigned" && assignment.inventory.status !== "delivered")) {
    await client.licenceAccessLog.create({ data: { customerId, orderId: SAFE_REF.test(orderId) ? orderId : null, assignmentId: SAFE_REF.test(assignmentId) ? assignmentId : null, action: "reveal_denied" }, select: { id: true } });
    log("warn", "licence.reveal_denied", { customerId });
    return { ok: false, code: "not_found" };
  }
  // Record first. If this write fails the error propagates and no key is returned.
  await client.licenceAccessLog.create({ data: { customerId, orderId, assignmentId, action: "reveal" }, select: { id: true } });
  const licenceKey = decryptSecret(assignment.inventory.keyCiphertext, input.encryptionKey);
  let firstReveal = false;
  if (assignment.inventory.status === "assigned") {
    // Only the key shown is marked delivered: the other units of the same line stay assigned until their own reveal.
    // false = a concurrent reveal got there first, which changes nothing.
    firstReveal = await markLicenceDelivered(client, assignment.inventoryId, input.now, `customer:${customerId}`);
  }
  log("info", "licence.revealed", { customerId, assignmentId }); // ids only, never the key
  return { ok: true, licenceKey, firstReveal };
}

// What a customer may see of the licences on their OWN orders.
//
//   list    never contains a key, a ciphertext or a fingerprint: only which item, which licence id, its state.
//   reveal  the one deliberate action that returns a key. It is owner-only, records a LicenceAccessLog row BEFORE the key
//           is decrypted (so a failed write means no key leaves), and marks the licence delivered with the existing
//           markDelivered logic the first time it is shown. A request for anything that is not the caller's own licence
//           gets the same "not found" as one that does not exist, and the refusal is recorded too.
//
// The key exists in plaintext only inside this function and in the one response built from its result. It is never logged.

import { LicenceError } from "../commerce/licence";
import { decryptSecret } from "../commerce/security";
import type { Db, PrismaClient } from "../db/prisma";
import { log } from "../logger";
import { markDelivered } from "./licences";

export interface LicenceItemView {
  orderItemId: string;
  productName: string;
  variantLabel: string | null;
  licences: { id: string; status: "assigned" | "delivered"; deliveredAt: Date | null }[];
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
      items: {
        orderBy: { id: "asc" },
        select: { id: true, productName: true, variantLabel: true, assignments: { where: { revokedAt: null, inventory: { status: { in: ["assigned", "delivered"] } } }, orderBy: { assignedAt: "asc" }, select: { id: true, deliveredAt: true, inventory: { select: { status: true } } } } },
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
      licences: i.assignments.map((l) => ({ id: l.id, status: l.inventory.status as "assigned" | "delivered", deliveredAt: l.deliveredAt })),
    })),
  };
}

export type RevealOutcome = { ok: true; licenceKey: string; firstReveal: boolean } | { ok: false; code: "not_found" };

const SAFE_REF = /^[A-Za-z0-9_-]{1,64}$/;

export async function revealLicence(client: PrismaClient, input: { customerId: string; orderId: string; assignmentId: string; encryptionKey: Buffer; now: Date }): Promise<RevealOutcome> {
  const { customerId, orderId, assignmentId } = input;
  const assignment = await client.licenceAssignment.findFirst({
    where: { id: assignmentId, revokedAt: null, orderItem: { orderId, order: { customerId } } },
    select: { orderItemId: true, inventory: { select: { status: true, keyCiphertext: true } } },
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
    try {
      await markDelivered(client, assignment.orderItemId, input.now);
      firstReveal = true;
    } catch (e) {
      // A concurrent reveal already marked it delivered: nothing to do.
      if (!(e instanceof LicenceError && e.code === "not_found")) throw e;
    }
  }
  log("info", "licence.revealed", { customerId, assignmentId }); // ids only, never the key
  return { ok: true, licenceKey, firstReveal };
}

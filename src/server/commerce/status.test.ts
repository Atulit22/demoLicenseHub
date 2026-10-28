import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  assertFulfilmentTransition, assertLicenceTransition, assertOrderTransition, assertPaymentTransition, canTransitionOrder, CATALOGUE_ORIGINS, FULFILMENT_STATUSES, FULFILMENT_TRANSITIONS,
  isFinalOrderStatus, LICENCE_STATUSES, LICENCE_TRANSITIONS, ORDER_STATUSES, ORDER_TRANSITIONS, PAYMENT_STATUSES, PAYMENT_TRANSITIONS, PRODUCT_STATUSES, TransitionError,
} from "./status";

const schema = readFileSync(new URL("../../../prisma/schema.prisma", import.meta.url), "utf8");
const enumValues = (name: string): string[] => {
  const body = new RegExp(`enum ${name} \\{([^}]*)\\}`).exec(schema)?.[1] ?? "";
  return body.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("//") && !l.startsWith("///"));
};

test("the Prisma enums and the TypeScript status lists never drift apart", () => {
  assert.deepEqual(enumValues("ProductStatus"), [...PRODUCT_STATUSES]);
  assert.deepEqual(enumValues("CatalogueOrigin"), [...CATALOGUE_ORIGINS]);
  assert.deepEqual(enumValues("OrderStatus"), [...ORDER_STATUSES]);
  assert.deepEqual(enumValues("PaymentStatus"), [...PAYMENT_STATUSES]);
  assert.deepEqual(enumValues("FulfilmentStatus"), [...FULFILMENT_STATUSES]);
  assert.deepEqual(enumValues("LicenceInventoryStatus"), [...LICENCE_STATUSES]);
});

test("every transition table covers every status and only points at real statuses", () => {
  for (const [table, all] of [[ORDER_TRANSITIONS, ORDER_STATUSES], [PAYMENT_TRANSITIONS, PAYMENT_STATUSES], [FULFILMENT_TRANSITIONS, FULFILMENT_STATUSES], [LICENCE_TRANSITIONS, LICENCE_STATUSES]] as const) {
    assert.deepEqual(Object.keys(table).sort(), [...all].sort());
    for (const targets of Object.values(table)) for (const t of targets as readonly string[]) assert.ok((all as readonly string[]).includes(t));
  }
});

test("the happy order path is allowed step by step", () => {
  const path = ["pending", "payment_pending", "paid", "processing", "fulfilled", "completed"] as const;
  for (let i = 0; i < path.length - 1; i++) assert.doesNotThrow(() => assertOrderTransition(path[i], path[i + 1]));
});

test("skipping steps, going backwards and leaving a final state are refused", () => {
  assert.throws(() => assertOrderTransition("pending", "paid"), TransitionError);
  assert.throws(() => assertOrderTransition("paid", "pending"), /cannot go from "paid" to "pending"/);
  assert.throws(() => assertOrderTransition("pending", "completed"), TransitionError);
  for (const final of ["cancelled", "refunded", "failed"] as const) {
    assert.equal(isFinalOrderStatus(final), true);
    for (const to of ORDER_STATUSES) assert.equal(canTransitionOrder(final, to), false);
  }
  assert.equal(isFinalOrderStatus("paid"), false);
});

test("failure, cancellation and refund paths exist where money or work is at stake", () => {
  assert.doesNotThrow(() => assertOrderTransition("pending", "cancelled"));
  assert.doesNotThrow(() => assertOrderTransition("payment_pending", "failed"));
  assert.doesNotThrow(() => assertOrderTransition("processing", "failed"));
  assert.doesNotThrow(() => assertOrderTransition("completed", "partially_refunded"));
  assert.doesNotThrow(() => assertOrderTransition("partially_refunded", "refunded"));
  assert.throws(() => assertOrderTransition("paid", "cancelled"), TransitionError); // money was taken: it leaves through a refund, not a cancel
});

test("payment, fulfilment and licence machines enforce their own order", () => {
  assert.doesNotThrow(() => assertPaymentTransition("pending", "paid"));
  assert.throws(() => assertPaymentTransition("failed", "paid"), TransitionError);
  assert.throws(() => assertPaymentTransition("unpaid", "paid"), TransitionError);
  assert.doesNotThrow(() => assertFulfilmentTransition("failed", "processing"));
  assert.throws(() => assertFulfilmentTransition("fulfilled", "processing"), TransitionError);
  assert.doesNotThrow(() => assertLicenceTransition("available", "reserved"));
  assert.doesNotThrow(() => assertLicenceTransition("reserved", "available")); // a lapsed reservation returns
  assert.throws(() => assertLicenceTransition("available", "assigned"), TransitionError); // must be reserved first
  assert.throws(() => assertLicenceTransition("delivered", "available"), TransitionError);
  assert.throws(() => assertLicenceTransition("revoked", "reserved"), TransitionError);
});

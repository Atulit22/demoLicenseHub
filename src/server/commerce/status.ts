// Typed statuses and the transitions allowed between them. Pure data and functions: no database, no
// framework. The Prisma enums in prisma/schema.prisma mirror these lists (status.test.ts keeps them in sync),
// so a status can never be an arbitrary string anywhere in the application.

export const PRODUCT_STATUSES = ["draft", "pending_review", "active", "inactive", "discontinued"] as const;
export type ProductStatus = (typeof PRODUCT_STATUSES)[number];

/** `reference` = publisher information only. `commercial` = a record LicenseHub has sourced and priced. */
export const CATALOGUE_ORIGINS = ["reference", "commercial"] as const;
export type CatalogueOrigin = (typeof CATALOGUE_ORIGINS)[number];

export const ORDER_STATUSES = ["pending", "payment_pending", "paid", "processing", "fulfilled", "completed", "cancelled", "refunded", "partially_refunded", "failed"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const PAYMENT_STATUSES = ["unpaid", "pending", "authorized", "paid", "failed", "refunded", "partially_refunded"] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const FULFILMENT_STATUSES = ["unfulfilled", "processing", "fulfilled", "failed"] as const;
export type FulfilmentStatus = (typeof FULFILMENT_STATUSES)[number];

export const LICENCE_STATUSES = ["available", "reserved", "assigned", "delivered", "revoked", "invalid"] as const;
export type LicenceStatus = (typeof LICENCE_STATUSES)[number];

export class TransitionError extends Error {
  readonly kind: string;
  readonly from: string;
  readonly to: string;
  constructor(kind: string, from: string, to: string) {
    super(`${kind}: cannot go from "${from}" to "${to}"`);
    this.name = "TransitionError";
    this.kind = kind;
    this.from = from;
    this.to = to;
  }
}

type Table<S extends string> = Readonly<Record<S, readonly S[]>>;

/**
 * Happy path: pending -> payment_pending -> paid -> processing -> fulfilled -> completed.
 * Failure and cancellation leave the path early; money that was taken can only leave through a refund state.
 * cancelled, refunded and failed are final.
 */
export const ORDER_TRANSITIONS: Table<OrderStatus> = {
  pending: ["payment_pending", "cancelled", "failed"],
  payment_pending: ["paid", "failed", "cancelled"],
  paid: ["processing", "refunded", "partially_refunded"],
  processing: ["fulfilled", "failed", "refunded", "partially_refunded"],
  fulfilled: ["completed", "refunded", "partially_refunded"],
  completed: ["refunded", "partially_refunded"],
  partially_refunded: ["refunded"],
  cancelled: [],
  refunded: [],
  failed: [],
};

export const PAYMENT_TRANSITIONS: Table<PaymentStatus> = {
  unpaid: ["pending"],
  pending: ["authorized", "paid", "failed"],
  authorized: ["paid", "failed"],
  paid: ["refunded", "partially_refunded"],
  partially_refunded: ["refunded"],
  failed: [],
  refunded: [],
};

export const FULFILMENT_TRANSITIONS: Table<FulfilmentStatus> = {
  unfulfilled: ["processing"],
  processing: ["fulfilled", "failed"],
  failed: ["processing"], // a failed fulfilment can be retried
  fulfilled: [],
};

/** available -> reserved -> assigned -> delivered. A reservation can lapse back; a bad key can be invalidated at any time. */
export const LICENCE_TRANSITIONS: Table<LicenceStatus> = {
  available: ["reserved", "invalid"],
  reserved: ["assigned", "available", "invalid"],
  assigned: ["delivered", "revoked", "invalid"],
  delivered: ["revoked", "invalid"],
  revoked: [],
  invalid: [],
};

const can = <S extends string>(table: Table<S>, from: S, to: S) => table[from].includes(to);
function assert<S extends string>(kind: string, table: Table<S>, from: S, to: S): void {
  if (!can(table, from, to)) throw new TransitionError(kind, from, to);
}

export const canTransitionOrder = (from: OrderStatus, to: OrderStatus) => can(ORDER_TRANSITIONS, from, to);
export const assertOrderTransition = (from: OrderStatus, to: OrderStatus) => assert("order", ORDER_TRANSITIONS, from, to);
export const assertPaymentTransition = (from: PaymentStatus, to: PaymentStatus) => assert("payment", PAYMENT_TRANSITIONS, from, to);
export const assertFulfilmentTransition = (from: FulfilmentStatus, to: FulfilmentStatus) => assert("fulfilment", FULFILMENT_TRANSITIONS, from, to);
export const assertLicenceTransition = (from: LicenceStatus, to: LicenceStatus) => assert("licence", LICENCE_TRANSITIONS, from, to);
export const isFinalOrderStatus = (s: OrderStatus) => ORDER_TRANSITIONS[s].length === 0;

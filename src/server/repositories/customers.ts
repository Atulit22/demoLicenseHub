// Customer and address persistence. Sign-in, passwords and sessions live in repositories/auth.ts. Every address
// read and write is scoped to its owner, so one customer's id can never reveal or change another's addresses. Orders copy an address as a snapshot (see orders.ts); editing an address later
// never changes an order.

import type { Db } from "../db/prisma";
import { inTransaction, isUniqueViolation, type PrismaClient } from "../db/prisma";
import type { AddressInput } from "../commerce/validation";

export class CustomerError extends Error {
  readonly code: "email_taken" | "not_found";
  constructor(code: CustomerError["code"]) {
    super(code);
    this.name = "CustomerError";
    this.code = code;
  }
}

const customerSelect = { id: true, email: true, name: true, countryCode: true, status: true, createdAt: true, updatedAt: true } as const;
export type CustomerRecord = { id: string; email: string; name: string | null; countryCode: string | null; status: "active" | "suspended" | "deleted"; createdAt: Date; updatedAt: Date };

export async function createCustomer(db: Db, input: { email: string; name?: string | null; countryCode?: string | null }): Promise<CustomerRecord> {
  try {
    return await db.customer.create({ data: { email: input.email.trim().toLowerCase(), name: input.name ?? null, countryCode: input.countryCode ?? null }, select: customerSelect });
  } catch (e) {
    if (isUniqueViolation(e, "email")) throw new CustomerError("email_taken");
    throw e;
  }
}

export const getCustomerById = (db: Db, id: string): Promise<CustomerRecord | null> => db.customer.findUnique({ where: { id }, select: customerSelect });
export const getCustomerByEmail = (db: Db, email: string): Promise<CustomerRecord | null> => db.customer.findUnique({ where: { email: email.trim().toLowerCase() }, select: customerSelect });

export async function updateCustomerProfile(db: Db, id: string, patch: { name?: string | null; countryCode?: string | null }): Promise<CustomerRecord> {
  try {
    return await db.customer.update({ where: { id }, data: patch, select: customerSelect });
  } catch (e) {
    if ((e as { code?: string }).code === "P2025") throw new CustomerError("not_found");
    throw e;
  }
}

// ---------- addresses ----------

export type AddressKind = "billing" | "shipping";
export interface AddressRecord extends AddressInput {
  id: string;
  customerId: string;
  kind: AddressKind;
  isDefault: boolean;
}

const addressSelect = { id: true, customerId: true, kind: true, isDefault: true, name: true, company: true, line1: true, line2: true, city: true, region: true, postalCode: true, countryCode: true, vatId: true } as const;

/** Adds an address. A new default replaces the previous default of the same kind, atomically. */
export async function addAddress(client: PrismaClient, customerId: string, kind: AddressKind, input: AddressInput, isDefault = false): Promise<AddressRecord> {
  return inTransaction(client, async (tx) => {
    if (isDefault) await tx.address.updateMany({ where: { customerId, kind, isDefault: true }, data: { isDefault: false } });
    return tx.address.create({ data: { customerId, kind, isDefault, ...input }, select: addressSelect });
  });
}

export const MAX_ADDRESSES_PER_CUSTOMER = 20;

/** Owner-scoped update. Returns null for a missing address and for someone else's alike. A new default replaces the old one. */
export async function updateAddress(client: PrismaClient, customerId: string, addressId: string, patch: Partial<AddressInput> & { kind?: AddressKind; isDefault?: boolean }): Promise<AddressRecord | null> {
  return inTransaction(client, async (tx) => {
    const current = await tx.address.findFirst({ where: { id: addressId, customerId }, select: { id: true, kind: true } });
    if (!current) return null;
    const kind = patch.kind ?? current.kind;
    if (patch.isDefault) await tx.address.updateMany({ where: { customerId, kind, isDefault: true, id: { not: addressId } }, data: { isDefault: false } });
    const { kind: _k, ...rest } = patch;
    void _k;
    return tx.address.update({ where: { id: addressId }, data: { ...rest, kind }, select: addressSelect });
  });
}

export const countAddresses = (db: Db, customerId: string): Promise<number> => db.address.count({ where: { customerId } });

/** Owner-scoped: returns null both for a missing address and for someone else's. */
export const getAddress = (db: Db, customerId: string, addressId: string): Promise<AddressRecord | null> => db.address.findFirst({ where: { id: addressId, customerId }, select: addressSelect });

export const listAddresses = (db: Db, customerId: string, kind?: AddressKind): Promise<AddressRecord[]> =>
  db.address.findMany({ where: { customerId, ...(kind ? { kind } : {}) }, select: addressSelect, orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }], take: 50 });

export async function deleteAddress(db: Db, customerId: string, addressId: string): Promise<boolean> {
  return (await db.address.deleteMany({ where: { id: addressId, customerId } })).count > 0;
}

/** The plain, immutable copy an order stores. */
export const snapshotAddress = (a: AddressInput): AddressInput => ({ name: a.name, company: a.company, line1: a.line1, line2: a.line2, city: a.city, region: a.region, postalCode: a.postalCode, countryCode: a.countryCode, vatId: a.vatId });

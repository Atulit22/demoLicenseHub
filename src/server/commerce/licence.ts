// Licence inventory and fulfilment rules. Pure functions over plain records; the LicenceInventory and
// LicenceAssignment tables sit behind them. The inventory is EMPTY: no licence keys exist, none are
// generated here, and nothing in the application creates one except stocking a key a supplier supplied.
//
// Lifecycle: available -> reserved -> assigned -> delivered (revoked / invalid can end a key's life).
// A key is stocked once (keyed fingerprint), reserved for one order item, and assigned at most once.
// Reservations are all-or-nothing per order: if any line cannot be covered, nothing is reserved.

import { assertLicenceTransition, type LicenceStatus } from "./status";
import { encryptSecret, fingerprintSecret } from "./security";

export interface LicenceRecord {
  id: string;
  variantId: string;
  supplierId: string | null;
  keyCiphertext: string;
  keyFingerprint: string;
  status: LicenceStatus;
  acquisitionCostCents: number | null;
  currency: string | null;
  reservedUntil: Date | null;
  /** Order item the key is reserved or assigned for. */
  orderItemId: string | null;
  deliveredAt: Date | null;
}

export type LicenceErrorCode = "duplicate_key" | "empty_key" | "insufficient_stock" | "no_reservation" | "reservation_expired" | "already_assigned" | "not_found" | "invalid_choice";
export class LicenceError extends Error {
  readonly code: LicenceErrorCode;
  constructor(code: LicenceErrorCode, message?: string) {
    super(message ?? code);
    this.name = "LicenceError";
    this.code = code;
  }
}

const replace = (records: readonly LicenceRecord[], next: readonly LicenceRecord[]): LicenceRecord[] => {
  const byId = new Map(next.map((r) => [r.id, r]));
  return records.map((r) => byId.get(r.id) ?? r);
};

/** Adds one supplied key to the inventory. The plaintext is encrypted immediately and never kept. */
export function stockLicence(
  records: readonly LicenceRecord[],
  input: { id: string; variantId: string; supplierId?: string | null; plaintextKey: string; acquisitionCostCents?: number | null; currency?: string | null },
  encryptionKey: Buffer,
): LicenceRecord[] {
  if (!input.plaintextKey || !input.plaintextKey.trim()) throw new LicenceError("empty_key");
  const keyFingerprint = fingerprintSecret(input.plaintextKey, encryptionKey);
  if (records.some((r) => r.keyFingerprint === keyFingerprint)) throw new LicenceError("duplicate_key", "this licence is already in the inventory");
  return [
    ...records,
    {
      id: input.id,
      variantId: input.variantId,
      supplierId: input.supplierId ?? null,
      keyCiphertext: encryptSecret(input.plaintextKey.trim(), encryptionKey),
      keyFingerprint,
      status: "available",
      acquisitionCostCents: input.acquisitionCostCents ?? null,
      currency: input.currency ?? null,
      reservedUntil: null,
      orderItemId: null,
      deliveredAt: null,
    },
  ];
}

const lapsed = (r: LicenceRecord, now: Date) => r.status === "reserved" && r.reservedUntil !== null && r.reservedUntil <= now;

/** Keys that can be sold now: available, plus reservations whose time has run out. */
export const availableCount = (records: readonly LicenceRecord[], variantId: string, now: Date): number => records.filter((r) => r.variantId === variantId && (r.status === "available" || lapsed(r, now))).length;

/** Returns lapsed reservations to `available`. */
export function releaseExpired(records: readonly LicenceRecord[], now: Date): LicenceRecord[] {
  return records.map((r) => (lapsed(r, now) ? { ...r, status: "available" as const, reservedUntil: null, orderItemId: null } : r));
}

export interface ReservationRequest {
  orderItemId: string;
  variantId: string;
  quantity: number;
}

/** Reserves keys for every request, or for none. Oldest keys first. */
export function reserveLicences(records: readonly LicenceRecord[], requests: readonly ReservationRequest[], now: Date, ttlMs: number): LicenceRecord[] {
  const pool = releaseExpired(records, now);
  const taken = new Set<string>();
  const changes: LicenceRecord[] = [];
  for (const req of requests) {
    if (!Number.isInteger(req.quantity) || req.quantity < 1) throw new LicenceError("insufficient_stock", "quantity must be a positive whole number");
    const picks = pool.filter((r) => r.variantId === req.variantId && r.status === "available" && !taken.has(r.id)).slice(0, req.quantity);
    if (picks.length < req.quantity) throw new LicenceError("insufficient_stock", `only ${picks.length} of ${req.quantity} available for ${req.variantId}`);
    for (const r of picks) {
      assertLicenceTransition(r.status, "reserved");
      taken.add(r.id);
      changes.push({ ...r, status: "reserved", reservedUntil: new Date(now.getTime() + ttlMs), orderItemId: req.orderItemId });
    }
  }
  return replace(pool, changes);
}

/** Turns an order item's live reservations into assignments. Fails if they are missing or have lapsed. */
export function assignLicences(records: readonly LicenceRecord[], orderItemId: string, now: Date): LicenceRecord[] {
  const mine = records.filter((r) => r.orderItemId === orderItemId);
  if (mine.some((r) => r.status === "assigned" || r.status === "delivered")) throw new LicenceError("already_assigned");
  const reserved = mine.filter((r) => r.status === "reserved");
  if (reserved.length === 0) throw new LicenceError("no_reservation");
  if (reserved.some((r) => lapsed(r, now))) throw new LicenceError("reservation_expired");
  return replace(records, reserved.map((r) => (assertLicenceTransition(r.status, "assigned"), { ...r, status: "assigned" as const, reservedUntil: null })));
}

export function markDelivered(records: readonly LicenceRecord[], orderItemId: string, now: Date): LicenceRecord[] {
  const assigned = records.filter((r) => r.orderItemId === orderItemId && r.status === "assigned");
  if (assigned.length === 0) throw new LicenceError("not_found", "no assigned licences for this order item");
  return replace(records, assigned.map((r) => (assertLicenceTransition(r.status, "delivered"), { ...r, status: "delivered" as const, deliveredAt: now })));
}

export function revokeLicence(records: readonly LicenceRecord[], id: string): LicenceRecord[] {
  const r = records.find((x) => x.id === id);
  if (!r) throw new LicenceError("not_found");
  assertLicenceTransition(r.status, "revoked");
  return replace(records, [{ ...r, status: "revoked" }]);
}

export function invalidateLicence(records: readonly LicenceRecord[], id: string): LicenceRecord[] {
  const r = records.find((x) => x.id === id);
  if (!r) throw new LicenceError("not_found");
  assertLicenceTransition(r.status, "invalid");
  return replace(records, [{ ...r, status: "invalid", reservedUntil: null }]);
}

/**
 * Fulfils a paid order: reserve and assign every line, all or nothing. On shortage nothing changes and the
 * error says so, so the caller can mark fulfilment failed and alert a human; it never invents a key.
 */
export function fulfilLines(records: readonly LicenceRecord[], lines: readonly ReservationRequest[], now: Date, ttlMs = 15 * 60_000): LicenceRecord[] {
  let next = reserveLicences(records, lines, now, ttlMs);
  for (const line of lines) next = assignLicences(next, line.orderItemId, now);
  return next;
}

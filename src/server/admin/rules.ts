// Business rules of the admin application, as pure functions. The repositories apply them inside the transaction
// that makes the change, against the row as it is at that moment, so a client can neither skip nor race them.
// Nothing here relaxes a commerce rule (commerce/variant.ts, commerce/supplier.ts): it only refuses changes that
// would let an administrator sidestep one.

import { isCents, isCurrency } from "../commerce/money";
import { validateMapping, type MappingStatus } from "../commerce/supplier";
import type { Availability } from "../commerce/variant";
import type { CatalogueOrigin, ProductStatus } from "../commerce/status";
import { fail, ok, type Result } from "../commerce/validation";

export type AdminRuleCode =
  | "not_found"
  | "conflict"
  | "in_use"
  | "reference_only"
  | "invalid_hierarchy"
  | "not_permitted"
  | "forbidden"
  | "invalid_price"
  | "invalid_mapping"
  | "self_change"
  | "last_super_admin";

export class AdminRuleError extends Error {
  readonly code: AdminRuleCode;
  constructor(code: AdminRuleCode, message: string) {
    super(message);
    this.name = "AdminRuleError";
    this.code = code;
  }
}

// ---------- catalogue records ----------

/** Statuses a reference-only record may hold: it is publisher information and can never be activated or sold. */
const REFERENCE_STATUSES: readonly ProductStatus[] = ["draft", "inactive", "discontinued"];

/**
 * A reference record (origin "reference") can never be `active` or `pending_review`: it is not a commercial offer.
 * Activating a commercial record is an approval and needs `catalogue:approve`, which the caller checks.
 */
export function checkStatusChange(current: { origin: CatalogueOrigin; status: ProductStatus }, next: ProductStatus): { needsApproval: boolean } {
  if (current.origin === "reference" && !REFERENCE_STATUSES.includes(next)) {
    throw new AdminRuleError("reference_only", "A reference product is publisher information only. It cannot be activated or put into review.");
  }
  return { needsApproval: next === "active" && current.status !== "active" };
}

/**
 * Availability is restrictive by default: anyone may mark something unavailable, out of stock or unknown. Saying it is
 * (or may be) in stock needs a commercial record sold through a supplier that is mapped, active and has a confirmed agreement.
 */
export function checkAvailabilityChange(current: { origin: CatalogueOrigin; resaleAuthorised: boolean }, next: Availability): void {
  if (next !== "in_stock" && next !== "low_stock") return;
  if (current.origin !== "commercial") throw new AdminRuleError("reference_only", "A reference product cannot be marked as available.");
  if (!current.resaleAuthorised) throw new AdminRuleError("not_permitted", "Availability can only be set to in stock once a mapped, active supplier with a confirmed agreement covers this product.");
}

// ---------- prices ----------

export const MAX_PRICE_CENTS = 100_000_000; // 1,000,000.00: far above any licence, well inside a 32-bit integer

export interface PriceInput {
  currency: string;
  referencePriceCents: number | null;
  sellingPriceCents: number | null;
  listPriceCents: number | null;
  taxInclusive: boolean;
}

/** Shape-checks a price write. Amounts are whole cents; nothing is derived from a client-supplied total. */
export function parsePriceInput(body: Record<string, unknown>): Result<PriceInput> {
  const errors: string[] = [];
  if (!isCurrency(body.currency)) errors.push("currency must be a three-letter ISO 4217 code in capitals");
  const cents = (key: string): number | null => {
    const v = body[key];
    if (v === undefined || v === null) return null;
    if (!isCents(v) || v > MAX_PRICE_CENTS) {
      errors.push(`${key} must be a whole number of cents from 0 to ${MAX_PRICE_CENTS}`);
      return null;
    }
    return v;
  };
  const referencePriceCents = cents("referencePriceCents");
  const sellingPriceCents = cents("sellingPriceCents");
  const listPriceCents = cents("listPriceCents");
  if (typeof body.taxInclusive !== "boolean") errors.push("taxInclusive must be true or false");
  if (sellingPriceCents !== null && sellingPriceCents <= 0) errors.push("sellingPriceCents must be greater than zero (leave it empty when there is no price)");
  if (listPriceCents !== null && sellingPriceCents === null) errors.push("a list (\"was\") price needs a selling price");
  if (listPriceCents !== null && sellingPriceCents !== null && listPriceCents <= sellingPriceCents) errors.push("the list price must be higher than the selling price, or left empty");
  if (errors.length) return fail(...errors);
  return ok({ currency: body.currency as string, referencePriceCents, sellingPriceCents, listPriceCents, taxInclusive: body.taxInclusive as boolean });
}

/** LicenseHub's own prices belong to commercial records only: a reference record stays unpriced. */
export function checkPriceChange(current: { origin: CatalogueOrigin }, input: PriceInput): void {
  if (current.origin !== "commercial" && (input.sellingPriceCents !== null || input.listPriceCents !== null)) {
    throw new AdminRuleError("reference_only", "A reference product cannot have a LicenseHub price. Only the publisher's reference price can be recorded.");
  }
}

// ---------- hierarchy ----------

export function checkSubcategoryBelongs(categoryId: string, subcategory: { categoryId: string } | null): void {
  if (subcategory && subcategory.categoryId !== categoryId) throw new AdminRuleError("invalid_hierarchy", "That subcategory does not belong to the chosen category.");
}

// ---------- supplier mappings ----------

/**
 * The existing mapping rules (a SKU; a mapped entry points at a variant; others do not), plus: only a commercial
 * record can be mapped. A reference record has no commercial standing, so a supplier SKU cannot make it resellable.
 */
export function checkMapping(input: { supplierId: string; supplierSku: string; variantId: string | null; mappingStatus: MappingStatus }, variant: { origin: CatalogueOrigin } | null): void {
  const errors = validateMapping(input);
  if (errors.length) throw new AdminRuleError("invalid_mapping", errors.join("; "));
  if (input.mappingStatus === "mapped") {
    if (!variant) throw new AdminRuleError("not_found", "That product does not exist.");
    if (variant.origin !== "commercial") throw new AdminRuleError("reference_only", "A reference product cannot be mapped to a supplier product. Import it as a commercial record first.");
  }
}

// ---------- administrators ----------

export interface AdminChange {
  actorId: string;
  target: { id: string; role: "admin" | "super_admin"; status: "active" | "disabled" };
  role?: "admin" | "super_admin";
  status?: "active" | "disabled";
  /** Active super administrators in the database, including the target when it is one. */
  activeSuperAdmins: number;
}

/**
 * An administrator can change other administrators, never themselves: nobody can grant themselves a role or
 * re-enable their own account. The last active super administrator can be neither demoted nor disabled,
 * so the system cannot lock itself out of its own configuration.
 */
export function checkAdminChange(c: AdminChange): void {
  if (c.actorId === c.target.id) throw new AdminRuleError("self_change", "You cannot change your own role or status.");
  const losesSuper = c.target.role === "super_admin" && c.target.status === "active" && ((c.role !== undefined && c.role !== "super_admin") || c.status === "disabled");
  if (losesSuper && c.activeSuperAdmins <= 1) throw new AdminRuleError("last_super_admin", "This is the last active super administrator.");
}

// ---------- customers ----------

/** Support can suspend and reinstate. A deleted account is final, and "deleted" is never set from here. */
export function checkCustomerStatus(current: "active" | "suspended" | "deleted", next: "active" | "suspended"): void {
  if (current === "deleted") throw new AdminRuleError("not_permitted", "A deleted account cannot be changed.");
  if (current === next) throw new AdminRuleError("conflict", `The account is already ${next}.`);
}

// ---------- licence keys ----------

/**
 * An administrator may take a key out of circulation only while it is untouched stock (`available`), by marking it `invalid`
 * (the existing terminal state for a key that must not be sold). A reserved key belongs to an order in progress; an assigned
 * or delivered key is already in a customer's hands. Withdrawing one of those (`revoked`) is allowed by the lifecycle table
 * but needs a replacement/refund flow that does not exist yet, so it is refused here instead of being done silently.
 */
export function checkLicenceDisable(status: string): void {
  if (status === "available") return;
  if (status === "invalid" || status === "revoked") throw new AdminRuleError("conflict", `This key is already ${status} and cannot be used.`);
  if (status === "reserved") throw new AdminRuleError("not_permitted", "This key is reserved for an order in progress. Disable it after the order is fulfilled or the reservation lapses.");
  throw new AdminRuleError("not_permitted", `This key is ${status}: it is already with a customer. Withdrawing a sold key needs a replacement or refund process, which is not available yet.`);
}

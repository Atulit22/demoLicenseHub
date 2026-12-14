// What may go into an audit record, and how a change is described. Pure functions, no I/O.
//
// A record says WHO did WHAT to WHICH entity, and for an update the before/after of only the fields that changed.
// It never carries a secret: values are dropped by key name (the same rule the logger uses), long strings are cut,
// and the whole record is capped, so a careless caller cannot put a password, token or licence key into history.

import { redact } from "../logger";

/** The audit actions the admin application writes. A new mutation adds its verb here, so the list is reviewable. */
export const AUDIT_ACTIONS = [
  "publisher.create", "publisher.update", "publisher.delete",
  "category.create", "category.update", "category.delete",
  "subcategory.create", "subcategory.update", "subcategory.delete",
  "family.update",
  "product.update", "product.status", "product.availability", "product.image_add", "product.image_edit", "product.image_remove", "navigation.update", "navigation.reset",
  "price.set", "price.clear",
  "supplier.create", "supplier.update", "supplier.agreement",
  "mapping.create", "mapping.update",
  "cost.add",
  "licence.import", "licence.disable", "licence.batch.withdraw", "licence.expiry.set", "licence.expiry.clear",
  "product.import", "product.import.rollback",
  "product.create", "product.duplicate", "product.promote", "product.demote",
  "stock.own",
  "customer.status",
  "order.cancel", "order.fulfil", "order.fulfil_manual", "order.fulfilment_note", "order.processing", "order.welcome_email", "exception.resolve", "email.retry",
  "refund.request", "refund.process", "refund.retry", "refund.complete", "refund.fail",
  "provider_case.open", "provider_case.update", "provider_case.reopen", "provider_case.release",
  "admin.role", "admin.status",
  "admin.password.change", "admin.password.reset",
  "admin.mfa.enable", "admin.mfa.disable", "admin.mfa.reset", "admin.mfa.recovery_used", "admin.mfa.recovery_regenerate",
  "admin.invite", "admin.invite.revoke", "admin.invite.accept",
  "admin.session.revoke",
  // sign-in events for an administrator who exists (a sign-in for an unknown address has nobody to attribute it to and is only logged)
  "admin.login", "admin.login.failed", "admin.logout",
  "coupon.create", "coupon.update", "coupon.delete",
  "support.reply", "support.status", "refund_request.decide", "licence_report.decide",
  "settings.update",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

const MAX_STRING = 500;
const MAX_BYTES = 8 * 1024;

function clip(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => clip(v, depth + 1));
  if (value && typeof value === "object") return depth > 4 ? "[truncated]" : Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clip(v, depth + 1)]));
  return value;
}

/** Redacts secret-looking keys, shortens long values and bounds the size. Always returns a plain JSON object. */
export function safeMetadata(metadata: Record<string, unknown> | undefined): Record<string, unknown> {
  const cleaned = clip(redact(metadata ?? {})) as Record<string, unknown>;
  const size = new TextEncoder().encode(JSON.stringify(cleaned)).length;
  return size <= MAX_BYTES ? cleaned : { truncated: true, keys: Object.keys(cleaned).slice(0, 50) };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** `{ field: { from, to } }` for the listed fields whose value differs. A field that is undefined in `after` was not provided and is skipped; null is a value. Empty when nothing changed. */
export function diffFields<T extends Record<string, unknown>>(before: T, after: Partial<T>, fields: readonly (keyof T & string)[]): Record<string, { from: unknown; to: unknown }> {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const f of fields) if (after[f] !== undefined && !same(before[f], after[f])) out[f] = { from: before[f] ?? null, to: after[f] ?? null };
  return out;
}

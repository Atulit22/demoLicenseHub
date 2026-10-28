// One place that turns a thrown error into an HTTP response. Known domain and persistence errors become
// a stable { error: { code } } with the right status; anything else is logged (name, code and the first line
// of the message only: never SQL, parameters, stack traces or secrets) and answered with a generic 500.

import { AdminRuleError } from "../admin/rules";
import { AuthorizationError } from "../auth/authorization";
import { AdminError } from "../repositories/auth";
import { CustomerError } from "../repositories/customers";
import { SupplierError } from "../repositories/suppliers";
import { Prisma } from "../db/prisma";
import { errorFields, log } from "../logger";
import { LicenceError } from "./licence";
import { PaymentMismatchError, PaymentNotConfiguredError, WebhookVerificationError } from "./payment";
import { TransitionError } from "./status";

function body(status: number, code: string, message?: string): Response {
  return Response.json({ error: { code, ...(message ? { message } : {}) } }, { status, headers: { "Cache-Control": "no-store" } });
}

export function errorResponse(e: unknown, where: string): Response {
  if (e instanceof AuthorizationError) return body(e.status, e.status === 401 ? "authentication_required" : "forbidden", e.status === 403 ? "You do not have permission to perform this action." : undefined);
  if (e instanceof AdminRuleError) return body(e.code === "not_found" ? 404 : e.code === "forbidden" ? 403 : e.code === "conflict" || e.code === "in_use" ? 409 : 422, e.code, e.message);
  if (e instanceof TransitionError) return body(409, "invalid_transition", "That change is not allowed from the current state.");
  if (e instanceof PaymentMismatchError) return body(422, "payment_mismatch", "The payment does not match the order.");
  if (e instanceof PaymentNotConfiguredError) return body(503, "payments_not_configured");
  if (e instanceof WebhookVerificationError) return body(400, "invalid_signature");
  if (e instanceof LicenceError) {
    const status = e.code === "not_found" ? 404 : e.code === "empty_key" ? 422 : 409;
    return body(status, `licence_${e.code}`);
  }
  if (e instanceof CustomerError) return body(e.code === "not_found" ? 404 : 409, `customer_${e.code}`);
  if (e instanceof AdminError) return body(e.code === "not_found" ? 404 : 409, `admin_${e.code}`);
  if (e instanceof SupplierError) return body(e.code === "not_found" ? 404 : 422, `supplier_${e.code}`);
  if (e instanceof Prisma.PrismaClientKnownRequestError) {
    if (e.code === "P2002") return body(409, "conflict", "That already exists.");
    if (e.code === "P2025") return body(404, "not_found");
    if (e.code === "P2003") return body(409, "conflict", "A related record does not exist or is still in use.");
  }
  log("error", "api.unexpected_error", { where, ...errorFields(e) });
  return body(500, "internal_error", "Something went wrong.");
}

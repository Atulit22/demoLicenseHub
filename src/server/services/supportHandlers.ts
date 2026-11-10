// Customer support API. Signed-in customers only; every operation is scoped to the caller's own tickets and orders (someone else's is a 404).
// Open while ordering is closed: a customer must be able to reach support about what they already bought.
//
//   GET  /api/support/tickets                 the caller's tickets
//   POST /api/support/tickets                 open one { subject, category, message, orderId?, refund?: { orderItemId?, reason } }
//   GET  /api/support/tickets/<id>            one ticket and its messages (never staff-internal notes)
//   POST /api/support/tickets/<id>/messages   reply { body }
//   POST /api/support/tickets/<id>/close      close it (a pending refund request or licence report is withdrawn)
//   POST /api/orders/<id>/licences/<assignmentId>/report { description }   report a licence key that does not work: opens a ticket + report

import { jsonError, jsonOk, route, type ApiDeps } from "../commerce/http";
import { fail, isId, isRecord, ok, unknownKeys, type Result } from "../commerce/validation";
import { openLicenceReport, type OpenReportOutcome } from "../repositories/licenceReports";
import { customerClose, customerReply, getTicketForCustomer, listTicketsForCustomer, openTicket, REFUND_REASONS, TICKET_CATEGORIES, type OpenTicketOutcome, type RefundReason, type TicketCategory } from "../repositories/support";

const NO_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

function text(v: unknown, key: string, errors: string[], min: number, max: number): string {
  if (typeof v !== "string" || v.trim().length < min || v.length > max || NO_CONTROL.test(v)) {
    errors.push(`${key} must be text of ${min} to ${max} characters`);
    return "";
  }
  return v.trim();
}

export interface OpenTicketBody {
  subject: string;
  category: TicketCategory;
  message: string;
  orderId: string | null;
  refund: { orderItemId: string | null; reason: RefundReason } | null;
}

export function parseOpenTicket(body: unknown): Result<OpenTicketBody> {
  if (!isRecord(body)) return fail("body must be a JSON object");
  const errors = unknownKeys(body, ["subject", "category", "message", "orderId", "refund"]);
  const subject = text(body.subject, "subject", errors, 3, 150);
  const message = text(body.message, "message", errors, 10, 5000);
  if (typeof body.category !== "string" || !(TICKET_CATEGORIES as readonly string[]).includes(body.category)) errors.push(`category must be one of ${TICKET_CATEGORIES.join(", ")}`);
  const orderId = body.orderId === undefined || body.orderId === null || body.orderId === "" ? null : isId(body.orderId) ? (body.orderId as string) : (errors.push("orderId must be a valid id"), null);
  let refund: OpenTicketBody["refund"] = null;
  if (body.refund !== undefined && body.refund !== null) {
    if (!isRecord(body.refund)) errors.push("refund must be an object");
    else {
      errors.push(...unknownKeys(body.refund, ["orderItemId", "reason"]).map((e) => `refund: ${e}`));
      const r = body.refund;
      if (typeof r.reason !== "string" || !(REFUND_REASONS as readonly string[]).includes(r.reason)) errors.push(`refund.reason must be one of ${REFUND_REASONS.join(", ")}`);
      const item = r.orderItemId === undefined || r.orderItemId === null || r.orderItemId === "" ? null : typeof r.orderItemId === "string" && /^[A-Za-z0-9:_-]{1,120}$/.test(r.orderItemId) ? r.orderItemId : (errors.push("refund.orderItemId is not valid"), null);
      refund = { orderItemId: item, reason: r.reason as RefundReason };
    }
  }
  return errors.length ? fail(...errors) : ok({ subject, category: body.category as TicketCategory, message, orderId, refund });
}

const parseReply = (body: unknown): Result<{ body: string }> => {
  if (!isRecord(body)) return fail("body must be a JSON object");
  const errors = unknownKeys(body, ["body"]);
  const b = text(body.body, "body", errors, 1, 5000);
  return errors.length ? fail(...errors) : ok({ body: b });
};

const OPEN_REFUSAL: Record<Exclude<OpenTicketOutcome, { ok: true }>["code"], [number, string]> = {
  order_not_found: [404, "That order was not found in your account."],
  order_required: [400, "Choose the order you want a refund for."],
  order_not_refundable: [409, "Only a paid order can be refunded. An unpaid order can simply be cancelled."],
  item_not_found: [404, "That item is not part of the order."],
  refund_already_requested: [409, "A refund request for this order is already being reviewed. You can follow it in your support requests."],
};

const parseLicenceReport = (body: unknown): Result<{ description: string }> => {
  if (!isRecord(body)) return fail("body must be a JSON object");
  const errors = unknownKeys(body, ["description"]);
  const description = text(body.description, "description", errors, 10, 2000);
  return errors.length ? fail(...errors) : ok({ description });
};

const REPORT_REFUSAL: Record<Exclude<OpenReportOutcome, { ok: true }>["code"], [number, string]> = {
  not_found: [404, "That licence was not found in your account."],
  not_delivered: [409, "Show the licence key first, then try it. If it does not work, report it here."],
  not_reportable: [409, "This licence can no longer be reported: it was already replaced or withdrawn, or the order was refunded or cancelled."],
  already_reported: [409, "This licence key has already been reported. You can follow it in your support requests."],
};

export function buildSupportHandlers(deps: Partial<ApiDeps> = {}) {
  return {
    /** POST /api/orders/<id>/licences/<assignmentId>/report: the owner of the order reports a key they were shown. Opens a ticket; changes no key. */
    reportLicence: route<{ description: string }>({
      method: "POST",
      auth: "customer",
      commerce: "open",
      rateLimit: { name: "support", by: "session" },
      parse: parseLicenceReport,
      run: async ({ session, input, db, params, now }) => {
        if (!isId(params.id) || !isId(params.assignmentId)) return jsonError(404, "not_found");
        const out = await openLicenceReport(db, { customerId: session!.id, orderId: params.id, assignmentId: params.assignmentId, description: input.description, now });
        if (!out.ok) {
          const [status, message] = REPORT_REFUSAL[out.code];
          return jsonError(status, out.code, message);
        }
        return jsonOk({ ticket: out.ticket }, 201);
      },
    }, deps),

    list: route({
      method: "GET",
      auth: "customer",
      commerce: "open",
      run: async ({ session, db }) => jsonOk({ tickets: await listTicketsForCustomer(db, session!.id) }),
    }, deps),

    open: route<OpenTicketBody>({
      method: "POST",
      auth: "customer",
      commerce: "open",
      rateLimit: { name: "support", by: "session" },
      parse: parseOpenTicket,
      run: async ({ session, input, db, now }) => {
        const out = await openTicket(db, { customerId: session!.id, ...input, now });
        if (!out.ok) {
          const [status, message] = OPEN_REFUSAL[out.code];
          return jsonError(status, out.code, message);
        }
        return jsonOk({ ticket: out.ticket }, 201);
      },
    }, deps),

    get: route({
      method: "GET",
      auth: "customer",
      commerce: "open",
      run: async ({ session, db, params }) => {
        if (!isId(params.id)) return jsonError(404, "not_found");
        const t = await getTicketForCustomer(db, session!.id, params.id);
        if (!t) return jsonError(404, "not_found");
        // internal notes are already excluded by the query; drop the flag from the customer's view entirely
        return jsonOk({ ticket: { ...t, messages: t.messages.map(({ internal: _internal, ...m }) => m) } }); // eslint-disable-line @typescript-eslint/no-unused-vars
      },
    }, deps),

    reply: route<{ body: string }>({
      method: "POST",
      auth: "customer",
      commerce: "open",
      rateLimit: { name: "support", by: "session" },
      parse: parseReply,
      run: async ({ session, input, db, params, now }) => {
        if (!isId(params.id)) return jsonError(404, "not_found");
        const out = await customerReply(db, { customerId: session!.id, ticketId: params.id, body: input.body, now });
        if (!out.ok) return out.code === "not_found" ? jsonError(404, "not_found") : jsonError(409, "ticket_closed", "This request is closed. Open a new one if you still need help.");
        return jsonOk({ ok: true }, 201);
      },
    }, deps),

    close: route({
      method: "POST",
      auth: "customer",
      commerce: "open",
      parse: (b) => (isRecord(b) && Object.keys(b).length === 0 ? ok(undefined) : fail("body must be an empty JSON object")),
      run: async ({ session, db, params, now }) => {
        if (!isId(params.id)) return jsonError(404, "not_found");
        return (await customerClose(db, { customerId: session!.id, ticketId: params.id, now })) ? jsonOk({ ok: true }) : jsonError(404, "not_found");
      },
    }, deps),
  };
}

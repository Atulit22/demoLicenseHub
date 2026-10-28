import { buildHandlers } from "@/server/services/handlers";

// POST /api/payments/webhook/<provider>: provider-to-server. The provider's signature over the raw body is the only credential.
export const POST = buildHandlers().webhook;

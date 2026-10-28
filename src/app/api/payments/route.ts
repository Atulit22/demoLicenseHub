import { buildHandlers } from "@/server/services/handlers";

// POST /api/payments { orderId } with an Idempotency-Key header. The amount is the order's stored total; 503 until a provider is configured.
export const POST = buildHandlers().paymentsPost;

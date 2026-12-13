import { buildHandlers } from "@/server/services/handlers";

// POST /api/payments/capture { orderId }: after the customer approved at the provider (PayPal), this server takes the money and applies the
// provider's answer. The browser's report of success is never trusted; only the provider's answer to this server is.
export const POST = buildHandlers().paymentCapture;

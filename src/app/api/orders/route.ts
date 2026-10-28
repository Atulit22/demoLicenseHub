import { buildHandlers } from "@/server/services/handlers";

// GET  /api/orders  the signed-in customer's orders (cursor-paged)
// POST /api/orders  creates an order from the customer's server cart. Body: addresses only. Header: Idempotency-Key.
const h = buildHandlers();
export const GET = h.ordersGet;
export const POST = h.ordersPost;

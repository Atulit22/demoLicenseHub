import { buildHandlers } from "@/server/services/handlers";

// GET /api/payments/<id>: the signed-in customer's own payment; anyone else's is a 404.
export const GET = buildHandlers().paymentGet;

import { buildHandlers } from "@/server/services/handlers";

// GET /api/cart/check: is every line still orderable at the price in the cart? Read-only.
export const GET = buildHandlers().cartCheck;

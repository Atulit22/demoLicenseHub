import { buildHandlers } from "@/server/services/handlers";

// POST /api/cart/refresh: accept the current prices after a price moved. The body is empty.
export const POST = buildHandlers().cartRefresh;

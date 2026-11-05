import { buildHandlers } from "@/server/services/handlers";

// POST /api/orders/<id>/restore-basket: put an unpaid order's items back in the customer's basket.
export const POST = buildHandlers().orderRestoreBasket;

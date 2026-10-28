import { buildHandlers } from "@/server/services/handlers";

// POST /api/fulfilment { orderId }: administrator-only. Reserves and assigns licences for a paid order.
export const POST = buildHandlers().fulfilmentPost;

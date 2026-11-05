import { buildAdminApi } from "@/server/admin/api";

// POST /api/admin/refunds/<id>/retry (refunds:process): send a failed refund to the payment provider again
const api = buildAdminApi();
export const POST = api.refundRetryPost;

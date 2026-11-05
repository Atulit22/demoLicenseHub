import { buildAdminApi } from "@/server/admin/api";

// POST /api/admin/payments/<id>/refunds (refunds:process): refund part or all of a settled payment; confirm + reason + Idempotency-Key
const api = buildAdminApi();
export const POST = api.refundPost;

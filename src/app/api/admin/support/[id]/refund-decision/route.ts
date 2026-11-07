import { buildAdminApi } from "@/server/admin/api";

// POST /api/admin/support/<id>/refund-decision (support:manage; approving also needs refunds:process)
const api = buildAdminApi();
export const POST = api.supportRefundDecisionPost;

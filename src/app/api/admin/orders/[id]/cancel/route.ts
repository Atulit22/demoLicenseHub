import { buildAdminApi } from "@/server/admin/api";

// POST /api/admin/orders/<id>/cancel (orders:cancel): cancel an unpaid order; needs confirm + reason; audited
const api = buildAdminApi();
export const POST = api.orderCancelPost;

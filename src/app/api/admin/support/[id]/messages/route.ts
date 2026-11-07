import { buildAdminApi } from "@/server/admin/api";

// POST /api/admin/support/<id>/messages { body, internal?, status? } (support:manage)
const api = buildAdminApi();
export const POST = api.supportReplyPost;

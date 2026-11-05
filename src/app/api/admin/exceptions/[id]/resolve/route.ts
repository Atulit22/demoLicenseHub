import { buildAdminApi } from "@/server/admin/api";

// POST /api/admin/exceptions/<id>/resolve (orders:manage): close an exception; needs confirm + reason; audited
const api = buildAdminApi();
export const POST = api.exceptionResolvePost;

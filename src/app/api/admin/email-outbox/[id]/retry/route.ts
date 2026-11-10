import { buildAdminApi } from "@/server/admin/api";

// POST /api/admin/email-outbox/<id>/retry (orders:manage): send a permanently failed email again; needs confirm + reason; audited
const api = buildAdminApi();
export const POST = api.emailRetryPost;

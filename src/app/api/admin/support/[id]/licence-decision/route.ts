import { buildAdminApi } from "@/server/admin/api";

// POST /api/admin/support/<ticket id>/licence-decision (licences:manage and support:manage): replace, invalidate or decline a reported key
const api = buildAdminApi();
export const POST = api.licenceReportDecisionPost;

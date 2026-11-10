import { buildAdminApi } from "@/server/admin/api";

// POST /api/admin/provider-cases/<id>/release (refunds:process): resolve the case and end its refund hold; needs confirm + reason; audited
const api = buildAdminApi();
export const POST = api.providerCaseReleasePost;

import { buildAdminApi } from "@/server/admin/api";

// POST /api/admin/licences/<id>/disable (licences:manage): take an available key out of circulation; audited
const api = buildAdminApi();
export const POST = api.licenceDisablePost;

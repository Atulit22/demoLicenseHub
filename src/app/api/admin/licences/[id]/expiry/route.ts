import { buildAdminApi } from "@/server/admin/api";

// POST /api/admin/licences/<id>/expiry (licences:manage): record, correct or clear the supplier-confirmed expiry of one key; audited
const api = buildAdminApi();
export const POST = api.licenceExpiryPost;

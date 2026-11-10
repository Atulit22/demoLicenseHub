import { buildAdminApi } from "@/server/admin/api";

// POST /api/admin/licence-batches/<id>/withdraw (licences:manage): take the batch's unsold keys out of circulation; confirm + reason; audited
const api = buildAdminApi();
export const POST = api.licenceBatchWithdrawPost;

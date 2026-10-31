import { buildAdminApi } from "@/server/admin/api";

// GET /api/admin/licence-batches/<id> (licences:read): one import's provenance and the status of its keys
const api = buildAdminApi();
export const GET = api.licenceBatchGet;

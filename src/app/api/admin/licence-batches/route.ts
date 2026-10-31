import { buildAdminApi } from "@/server/admin/api";

// GET /api/admin/licence-batches (licences:read): the key imports, newest first. Counts only, never a key.
const api = buildAdminApi();
export const GET = api.licenceBatches;

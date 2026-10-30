import { buildAdminApi } from "@/server/admin/api";

// POST /api/admin/licences/import (licences:manage): preview or commit a bulk key import. Keys are never returned.
const api = buildAdminApi();
export const POST = api.licenceImport;

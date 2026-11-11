import { buildAuthHandlers } from "@/server/services/authHandlers";

// GET /api/customer/export: the signed-in customer's own data as a JSON download (no licence keys); rate-limited.
export const GET = buildAuthHandlers().dataExportGet;

import { buildAdminApi } from "@/server/admin/api";

// GET (settings:read) / PATCH (settings:manage) /api/admin/settings: business details used on invoices, support contact, stock alert level
const api = buildAdminApi();
export const GET = api.settings;
export const PATCH = api.settingsPatch;

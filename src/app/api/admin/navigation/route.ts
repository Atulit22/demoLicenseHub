import { buildAdminApi } from "@/server/admin/api";

// /api/admin/navigation: GET (settings:read) the menus in force; PATCH (settings:manage) replaces them with a validated set; DELETE restores the
// built-in menus. Links must stay on this site. See docs/NAVIGATION.md.
const api = buildAdminApi();
export const GET = api.navigationGet;
export const PATCH = api.navigationPatch;
export const DELETE = api.navigationDelete;

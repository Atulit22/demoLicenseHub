import { buildAuthHandlers } from "@/server/services/authHandlers";

// Every /api/admin/* path that has no route of its own lands here: authenticated and authorized first, then 404.
// Any new admin route must declare `auth: "admin"` and a permission (a test enforces that no admin route is open).
const [get, post, patch, del] = buildAuthHandlers().adminFallback;
export const GET = get;
export const POST = post;
export const PATCH = patch;
export const DELETE = del;

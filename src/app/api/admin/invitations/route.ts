import { buildAdminApi } from "@/server/admin/api";

// GET (admins:read) lists invitations; POST (admins:manage) invites an administrator with an explicit role.
const api = buildAdminApi();
export const GET = api.invitations;
export const POST = api.adminInvitePost;

import { buildAdminApi } from "@/server/admin/api";

// GET (catalogue:read) / POST (catalogue:write) /api/admin/publishers
const api = buildAdminApi();
export const GET = api.publishers;
export const POST = api.publisherPost;

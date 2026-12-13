import { buildAdminApi } from "@/server/admin/api";

// POST /api/admin/orders/<id>/welcome-email (orders:manage): staff queue the welcome email of a paid order. Audited; idempotent (never sent twice);
// assigns nothing and delivers nothing. A failed message is sent again with POST /api/admin/email-outbox/<outboxId>/retry.
const api = buildAdminApi();
export const POST = api.welcomeEmailPost;

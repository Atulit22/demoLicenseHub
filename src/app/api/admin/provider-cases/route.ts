import { buildAdminApi } from "@/server/admin/api";

// GET /api/admin/provider-cases (payments:read): refunds and disputes at the payment provider that LicenseHub did not make
const api = buildAdminApi();
export const GET = api.providerCases;

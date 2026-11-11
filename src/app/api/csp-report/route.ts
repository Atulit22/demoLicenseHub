import { buildCspReportHandler } from "@/server/services/cspReport";

// POST /api/csp-report: Content-Security-Policy violation reports from browsers (report-only). Logs sanitised fields; no database.
export const POST = buildCspReportHandler();

// POST /api/csp-report: where browsers send Content-Security-Policy violation reports (report-only policy, security/csp.ts).
//
// Browser-to-server and unauthenticated by nature (a browser sends no cookie or Origin it can be relied on for), so it does as little as
// possible: reads at most 16 KB, keeps only sanitised fields (no query strings, fragments or full URLs, which can carry one-time tokens),
// writes them to the log, and answers 204. It touches no database, so it cannot be used to fill one; a per-instance budget caps log volume.

import { log } from "../logger";
import { readCappedText } from "../security/body";
import { createReportBudget, parseCspReports } from "../security/csp";

export const CSP_REPORT_MAX_BYTES = 16 * 1024;
const budget = createReportBudget(120);

export function buildCspReportHandler(deps: { log?: typeof log; budget?: ReturnType<typeof createReportBudget> } = {}) {
  const write = deps.log ?? log;
  const b = deps.budget ?? budget;
  return async function POST(request: Request): Promise<Response> {
    const body = await readCappedText(request, CSP_REPORT_MAX_BYTES);
    if (!body.ok) return new Response(null, { status: body.reason === "too_large" ? 413 : 400 });
    let parsed: unknown;
    try {
      parsed = JSON.parse(body.text);
    } catch {
      return new Response(null, { status: 400 });
    }
    const reports = parseCspReports(parsed);
    const { allowed, droppedSoFar } = b.take(reports.length);
    for (const v of reports.slice(0, allowed)) write("warn", "csp.violation", { ...v });
    if (allowed < reports.length) write("warn", "csp.reports_dropped", { droppedSoFar });
    return new Response(null, { status: 204 });
  };
}

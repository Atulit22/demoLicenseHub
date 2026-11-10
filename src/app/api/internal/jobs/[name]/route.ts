import { buildJobsHandlers } from "@/server/services/jobsHandlers";

// POST /api/internal/jobs/<name>: called by the host's scheduler with Authorization: Bearer <JOBS_SECRET>. See docs/JOBS.md.
export const POST = buildJobsHandlers().jobRun;

// GET: the same endpoint for Vercel Cron, which can only send GET (with Authorization: Bearer <CRON_SECRET>; set CRON_SECRET to the
// JOBS_SECRET value). The POST handler receives the same URL and headers with the method changed, so the secret check, the 503 when no
// secret is configured and the overlap guard all apply exactly as for POST. The job endpoint takes no body. (Built from url + headers:
// Next.js's request object cannot be copied with `new Request(request, init)`.)
export const GET: typeof POST = (request, ctx) => POST(new Request(request.url, { method: "POST", headers: request.headers }), ctx);

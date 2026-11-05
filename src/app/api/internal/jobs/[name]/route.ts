import { buildJobsHandlers } from "@/server/services/jobsHandlers";

// POST /api/internal/jobs/<name>: called by the host's scheduler with Authorization: Bearer <JOBS_SECRET>. See docs/JOBS.md.
export const POST = buildJobsHandlers().jobRun;

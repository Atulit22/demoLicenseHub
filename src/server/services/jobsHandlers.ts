// The scheduler-facing job endpoint: POST /api/internal/jobs/<name>, authenticated by JOBS_SECRET (commerce/http.ts, `internal: "jobs"`).
//   200  { job, status: "succeeded", summary }   the run finished
//   200  { job, status: "skipped" }              the job is already running; nothing to do, not an error for the scheduler
//   500  { job, status: "failed" }               the run failed (recorded in JobRun; the scheduler should alert on non-2xx)
//   404  unknown job name

import { jsonError, jsonOk, route, type ApiDeps, type Handler } from "../commerce/http";
import { providerForPayment, resolvePaymentProvider } from "../commerce/providers";
import { jobNamed, runJob } from "../jobs";
import { defaultMailTransport } from "../mail/transport";

export function buildJobsHandlers(deps: Partial<ApiDeps> = {}) {
  const r = (spec: Parameters<typeof route<undefined>>[0]): Handler => route<undefined>(spec, deps);
  return {
    jobRun: r({
      method: "POST",
      auth: "none",
      commerce: "open",
      internal: "jobs",
      run: async ({ db, params, config }) => {
        const job = jobNamed(params.name ?? "");
        if (!job) return jsonError(404, "unknown_job");
        const env = deps.env ?? process.env;
        const mail = deps.mail ?? defaultMailTransport(env);
        const outcome = await runJob(job, "schedule", { db, now: deps.now ?? (() => new Date()), mail, payments: resolvePaymentProvider(config.paymentProvider, { env, webhookSecret: config.paymentWebhookSecret }), providerFor: (key) => providerForPayment(key, config, env), env });
        if (outcome.status === "failed") return jsonOk({ job: job.name, status: "failed", error: outcome.error }, 500);
        return jsonOk({ job: job.name, ...outcome });
      },
    }),
  };
}

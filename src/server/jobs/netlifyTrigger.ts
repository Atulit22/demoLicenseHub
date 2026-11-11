// Netlify Scheduled Functions cannot run the job code themselves: they have a 30 s limit, and the jobs need the app's database, mail and
// payment configuration. Each scheduled function therefore just calls the app's own authenticated endpoint, POST /api/internal/jobs/<name>
// (src/app/api/internal/jobs/[name]/route.ts), so authentication, the overlap guard and the JobRun record are exactly those of any other
// scheduler. No server code is imported here: this file is bundled into the function on its own. See docs/NETLIFY.md.

export type TriggerEnv = Record<string, string | undefined>;

export type TriggerResult = { ok: true; status: number; body: string } | { ok: false; status: number | null; reason: string };

/** The job endpoint answers within the 30 s scheduled-function limit or the trigger gives up (the job may still finish on its own). */
export const TRIGGER_TIMEOUT_MS = 25_000;

/** The public origin to call. NEXT_PUBLIC_SITE_URL is the canonical domain (it is also what the CSRF check compares); Netlify's URL is the fallback. */
export function siteOrigin(env: TriggerEnv): string | null {
  const raw = (env.NEXT_PUBLIC_SITE_URL || env.URL || "").trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    const local = ["localhost", "127.0.0.1"].includes(u.hostname);
    if (u.protocol !== "https:" && !(local && u.protocol === "http:")) return null; // the bearer secret never travels over plain http
    return u.origin;
  } catch {
    return null;
  }
}

export async function triggerJob(name: string, env: TriggerEnv, fetchImpl: typeof fetch = fetch): Promise<TriggerResult> {
  if (!/^[A-Za-z]+$/.test(name)) return { ok: false, status: null, reason: "invalid job name" };
  const secret = env.JOBS_SECRET?.trim();
  if (!secret) return { ok: false, status: null, reason: "JOBS_SECRET is not set for functions" };
  const origin = siteOrigin(env);
  if (!origin) return { ok: false, status: null, reason: "NEXT_PUBLIC_SITE_URL is missing or not https" };
  try {
    const res = await fetchImpl(`${origin}/api/internal/jobs/${name}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}` },
      redirect: "error", // a redirect would replay the secret to another origin
      signal: AbortSignal.timeout(TRIGGER_TIMEOUT_MS),
    });
    const body = (await res.text()).slice(0, 500);
    return res.ok ? { ok: true, status: res.status, body } : { ok: false, status: res.status, reason: `job endpoint answered ${res.status}: ${body}` };
  } catch (e) {
    return { ok: false, status: null, reason: e instanceof Error ? e.name : "request failed" };
  }
}

/** Runs one job for a scheduled function. A failure is logged and thrown so Netlify's function log and alerts show it. */
export async function runScheduled(name: string, env: TriggerEnv = process.env): Promise<void> {
  const result = await triggerJob(name, env);
  if (!result.ok) {
    console.error(JSON.stringify({ level: "error", event: "scheduled_job_trigger_failed", job: name, status: result.status, reason: result.reason }));
    throw new Error(`Scheduled job ${name} failed: ${result.reason}`);
  }
  console.log(JSON.stringify({ level: "info", event: "scheduled_job_triggered", job: name, status: result.status, response: result.body }));
}

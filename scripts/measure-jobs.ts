// Measures the scheduled jobs in their steady state (nothing to do: no mail queued, no stale payment, no expired hold), against the embedded test
// PostgreSQL: SQL statements per run (what a remote database multiplies by its round-trip time) and wall time per run. Local only; it says nothing
// about Netlify, the network or a managed database. Used by docs/NETLIFY.md for the usage estimate.   npm run jobs:measure
import pg from "pg";
import { JOBS, runJob, type JobContext } from "../src/server/jobs/index.ts";
import { unconfiguredPaymentProvider } from "../src/server/commerce/payment.ts";
import { MemoryMailTransport } from "../src/server/mail/transport.ts";
import { ENABLED_ENV } from "../src/server/testing/fixtures.ts";
import { startTestDatabase } from "../src/server/testing/testdb.ts";

let statements = 0;
const origQuery = pg.Client.prototype.query as (...a: unknown[]) => unknown;
(pg.Client.prototype as unknown as { query: unknown }).query = function (this: unknown, ...a: unknown[]) { statements++; return origQuery.apply(this, a); };

const t = await startTestDatabase();
const RUNS = 30;
const rows: string[] = [];
try {
  const now = () => new Date();
  const ctx: JobContext = { db: t.db, now, mail: new MemoryMailTransport(), payments: unconfiguredPaymentProvider, env: ENABLED_ENV };
  for (const job of JOBS) {
    await runJob(job, "manual", ctx); // warm-up (connection, plan cache)
    const times: number[] = [];
    const before = statements;
    for (let i = 0; i < RUNS; i++) {
      const s = performance.now();
      const r = await runJob(job, "manual", ctx);
      times.push(performance.now() - s);
      if (r.status !== "succeeded") throw new Error(`${job.name}: ${JSON.stringify(r)}`);
    }
    times.sort((a, b) => a - b);
    rows.push(`${job.name.padEnd(28)} statements/run ${((statements - before) / RUNS).toFixed(1).padStart(5)}   median ${times[RUNS >> 1].toFixed(1).padStart(6)} ms   p95 ${times[Math.floor(RUNS * 0.95)].toFixed(1).padStart(6)} ms`);
  }
} finally {
  await t.stop();
}
console.log(`steady-state (empty queue) runs, ${RUNS} each, embedded PostgreSQL on this machine\n` + rows.join("\n"));

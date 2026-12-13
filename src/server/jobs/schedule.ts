// The cadence of every scheduled job, in ONE place. The registry text (index.ts), the stale-job watchdog (alertOperators.ts) and the Netlify
// cron literals (netlify/functions/jobs-*.mts, which must stay literal for Netlify to read them) are checked against this by
// schedule.test.ts, so they cannot drift apart. Pure data: no imports, safe to load from a test without a database.
//
// Why these intervals (docs/NETLIFY.md, "Scheduling"): the Netlify Free plan has 300 credits a month with a HARD limit, and every tick costs two
// function runs, so no job runs more often than its business function needs. None of them guards correctness on its own:
//   * a lapsed stock hold is taken over by the next buyer inside the reservation query itself (repositories/reservations.ts), and a payment is only
//     accepted while its hold stands, so releaseExpiredReservations is housekeeping (stock shown as held, and orders shown as pending, a little longer);
//   * settleStalePayments only looks at payments older than the hold plus 10 minutes (STALE_GRACE_MS) and is the safety net for a missed webhook;
//   * sendEmails delays a receipt or "licence ready" notice by at most its interval; token emails (verification, reset, invitation) do not use it.
export const JOB_INTERVAL_MINUTES = {
  sendEmails: 5,
  releaseExpiredReservations: 10,
  settleStalePayments: 10,
  reconcilePayments: 60,
  checkIntegrity: 60,
  alertOperators: 15,
} as const;

export type ScheduledJobName = keyof typeof JOB_INTERVAL_MINUTES;

export const everyText = (minutes: number): string => (minutes === 1 ? "every minute" : minutes === 60 ? "every hour" : `every ${minutes} minutes`);

// Reads the cadence out of the restricted cron forms the scheduled functions use, so a test can compare it with schedule.ts. Only
// "<minutes> * * * *" with minutes = "*/N", one number, or a comma list is understood: anything else throws, never guesses.

/** The minutes of the hour at which a "<minutes> * * * *" expression fires (UTC). */
export function firingMinutes(cron: string): number[] {
  const m = /^(\*\/\d+|\d+(?:,\d+)*) \* \* \* \*$/.exec(cron.trim());
  if (!m) throw new Error(`unsupported cron expression: ${cron}`);
  const field = m[1];
  const step = /^\*\/(\d+)$/.exec(field);
  const minutes = step ? Array.from({ length: Math.ceil(60 / Number(step[1])) }, (_, i) => i * Number(step[1])) : field.split(",").map(Number);
  if (minutes.some((x) => !Number.isInteger(x) || x < 0 || x > 59) || new Set(minutes).size !== minutes.length) throw new Error(`bad minutes in cron expression: ${cron}`);
  return minutes.sort((a, b) => a - b);
}

/** The spacing in minutes between firings, which must be even (including across the top of the hour) and divide an hour; otherwise throws. */
export function cadenceMinutes(cron: string): number {
  const mins = firingMinutes(cron);
  const gaps = mins.map((x, i) => (i === mins.length - 1 ? mins[0] + 60 - x : mins[i + 1] - x));
  if (new Set(gaps).size !== 1) throw new Error(`uneven cadence: ${cron}`);
  return gaps[0];
}

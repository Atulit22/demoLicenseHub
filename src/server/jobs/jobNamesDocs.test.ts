import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// Operators schedule jobs from the runbooks; the endpoint matches names exactly (jobNamed), so a wrong name is a 404 and the job never
// runs. This keeps the runbooks and the registry (src/server/jobs/index.ts) in step. No database, no imports of server code.
const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const registry = [...read("src/server/jobs/index.ts").matchAll(/^\s{4}name: "([A-Za-z]+)",/gm)].map((m) => m[1]);
const kebab = (n: string) => n.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

const RUNBOOKS = ["README.md", "docs/JOBS.md", "docs/OPERATIONS.md", "docs/PAYMENTS-STRIPE.md", "docs/PRODUCTION-COMMERCE-CHECKLIST.md", "docs/ORDER-LIFECYCLE.md", ".env.example"];

test("the registry is readable (guards this test against a refactor that would make it pass vacuously)", () => {
  assert.ok(registry.length >= 3, `found ${registry.join(",")}`);
  assert.ok(registry.includes("sendEmails") && registry.includes("settleStalePayments") && registry.includes("releaseExpiredReservations"));
});

test("every /api/internal/jobs/<name> in the runbooks is a registered job", () => {
  for (const file of RUNBOOKS) {
    for (const m of read(file).matchAll(/\/api\/internal\/jobs\/([A-Za-z][\w-]*)/g)) assert.ok(registry.includes(m[1]), `${file}: "${m[1]}" is not a registered job (${registry.join(", ")})`);
  }
});

test("no runbook uses a kebab-case spelling of a registered job (send-emails, settle-stale-payments ...)", () => {
  for (const file of RUNBOOKS) {
    const text = read(file);
    for (const name of registry) assert.equal(text.includes(`\`${kebab(name)}\``) || text.includes(`/${kebab(name)}`), false, `${file} spells ${name} as ${kebab(name)}`);
  }
});

test("docs/JOBS.md lists every registered job", () => {
  const jobs = read("docs/JOBS.md");
  for (const name of registry) assert.ok(jobs.includes(`\`${name}\``), `docs/JOBS.md does not list ${name}`);
});

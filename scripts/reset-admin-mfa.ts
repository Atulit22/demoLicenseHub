// Break-glass recovery: switches two-step verification OFF for one administrator, from a terminal with database access.
//
//   npm run admin:reset-mfa -- --email boss@example.com
//
// For the case the web UI cannot cover: the ONLY super administrator lost their authenticator AND their recovery codes, so nobody
// is left who can reset them from the admin-users page. (If another super administrator exists, use that page instead: it asks for
// a reason and is audited under their name.)
//
// It removes the authenticator secret and every recovery code, ends the account's sessions, and writes an audit record
// (admin.mfa.reset, actor "operator@cli"). It does not touch the password, the role or any other account. The administrator enrols
// again at their next sign-in (where two-step verification is required). It shows which database it is about to change (never the
// credentials) and asks you to type the email address to confirm; --yes skips only that question.

import { config } from "dotenv";

config({ path: ".env.local", quiet: true });
config({ quiet: true });
import { createInterface } from "node:readline";

const arg = (name: string) => (process.argv.includes(`--${name}`) ? process.argv[process.argv.indexOf(`--${name}`) + 1] : undefined);
const flag = (name: string) => process.argv.includes(`--${name}`);

function fail(message: string): never {
  console.error(`admin:reset-mfa: ${message}`);
  process.exit(1);
}

const email = arg("email")?.trim().toLowerCase();
if (!email) fail("usage: npm run admin:reset-mfa -- --email <email> [--yes]");
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) fail("DATABASE_URL is not set");

function describeDatabase(url: string): string {
  try {
    const u = new URL(url);
    return `${u.hostname}${u.port ? `:${u.port}` : ""}${u.pathname}`; // never the user name or password
  } catch {
    return "(unparseable DATABASE_URL)";
  }
}

const target = describeDatabase(databaseUrl!);
if (!flag("yes")) {
  if (!process.stdin.isTTY) fail("no terminal available to confirm: re-run with --yes if this is intended");
  const answer = await new Promise<string>((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    rl.question(`Reset two-step verification for "${email}" in ${target}?\nType the email address to confirm: `, (a) => {
      rl.close();
      resolve(a);
    });
  });
  if (answer.trim().toLowerCase() !== email) fail("confirmation did not match; nothing was changed");
}

const { getDb } = await import("../src/server/db/prisma.ts");
const { findAdminByEmail } = await import("../src/server/repositories/auth.ts");
const { disableMfa } = await import("../src/server/repositories/adminLifecycle.ts");
const db = getDb();
let exitCode = 0;
try {
  const admin = await findAdminByEmail(db, email!);
  if (!admin) {
    console.error(`admin:reset-mfa: no administrator with that email in ${target}`);
    exitCode = 1;
  } else {
    const out = await disableMfa(db, { adminId: admin.id, adminEmail: "operator@cli", correlationId: "cli" }, admin.id, new Date(), { action: "admin.mfa.reset" });
    console.log(out.wasEnabled ? `Two-step verification reset for ${admin.email} in ${target}; ${out.sessionsEnded} session(s) ended.` : `${admin.email} had two-step verification off; sessions ended: ${out.sessionsEnded}.`);
  }
} catch (e) {
  console.error(`admin:reset-mfa: failed (${e instanceof Error ? e.name : "error"}). Is the database migrated? Try: npm run db:migrate`);
  exitCode = 1;
} finally {
  await db.$disconnect();
}
process.exit(exitCode);

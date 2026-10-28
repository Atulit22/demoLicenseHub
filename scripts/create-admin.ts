// Creates an administrator. This is the ONLY way to create one: there is no public endpoint for it.
//
//   npm run admin:create -- --email boss@example.com --name "Boss Person" --role super_admin
//
// Run by an operator who already has access to the database (DATABASE_URL). It:
//   - asks for the password twice with the terminal's echo off (or reads one line from stdin with --password-stdin)
//   - shows which database it is about to write to (host, port and name; never the credentials) and asks you to
//     type the email address to confirm (--yes skips only that question)
//   - validates the email, name, role and password with the same rules the API uses, hashes the password
//     with scrypt, and stores only the hash
//   - creates exactly the role you named (admin | super_admin) and nothing else; it refuses an email that
//     already belongs to an administrator
//   - never prints the password or its hash, and never touches customers, products or orders
//
// The seed (npm run db:seed) never creates administrators.

import { config } from "dotenv";

config({ path: ".env.local", quiet: true });
config({ quiet: true });
import { createInterface } from "node:readline";
import { Writable } from "node:stream";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

function fail(message: string): never {
  console.error(`admin:create: ${message}`);
  process.exit(1);
}

const email = arg("email");
const name = arg("name");
const role = arg("role");
if (!email || !name || !role) fail('usage: npm run admin:create -- --email <email> --name "<name>" --role <admin|super_admin> [--password-stdin] [--yes]');
if (role !== "admin" && role !== "super_admin") fail("--role must be admin or super_admin");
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

// ---------- input ----------

const interactive = Boolean(process.stdin.isTTY);
const lineQueue: string[] = [];
let lineWaiter: ((l: string | null) => void) | null = null;
let stdinClosed = false;
const lines = createInterface({ input: process.stdin, terminal: false });
lines.on("line", (l) => (lineWaiter ? ((w) => ((lineWaiter = null), w(l)))(lineWaiter) : lineQueue.push(l)));
lines.on("close", () => {
  stdinClosed = true;
  lineWaiter?.(null);
});
const nextLine = (): Promise<string | null> => (lineQueue.length ? Promise.resolve(lineQueue.shift()!) : stdinClosed ? Promise.resolve(null) : new Promise((r) => (lineWaiter = r)));

/** Reads a line from a terminal with echo off. */
function promptHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    let muted = false;
    const out = new Writable({
      write(chunk, _enc, cb) {
        if (!muted) process.stdout.write(chunk);
        cb();
      },
    });
    lines.close();
    const rl = createInterface({ input: process.stdin, output: out, terminal: true });
    rl.question(question, (answer) => {
      process.stdout.write("\n");
      rl.close();
      resolve(answer);
    });
    muted = true;
  });
}

async function readPassword(): Promise<string> {
  if (flag("password-stdin")) {
    const line = await nextLine();
    if (line === null || line === "") fail("--password-stdin: no password on standard input");
    return line;
  }
  if (!interactive) fail("no terminal available: pass --password-stdin and pipe the password in");
  const first = await promptHidden("Password: ");
  const second = await promptHidden("Repeat password: ");
  if (first !== second) fail("the two passwords do not match");
  return first;
}

async function confirm(target: string): Promise<void> {
  if (flag("yes")) return;
  if (!interactive) fail("no terminal available to confirm: re-run with --yes if this is intended");
  const answer = await new Promise<string>((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    rl.question(`Create ${role} "${email}" in ${target}?\nType the email address to confirm: `, (a) => {
      rl.close();
      resolve(a);
    });
  });
  if (answer.trim().toLowerCase() !== email!.trim().toLowerCase()) fail("confirmation did not match; nothing was created");
}

// ---------- run ----------

const target = describeDatabase(databaseUrl!);
const password = await readPassword();
await confirm(target);

const { getDb } = await import("../src/server/db/prisma.ts");
const { createAdminAccount } = await import("../src/server/auth/admin.ts");
const db = getDb();
let exitCode = 0;
try {
  const result = await createAdminAccount({ db, now: new Date() }, { email, name, password, role });
  if (result.ok) {
    console.log(`Created ${result.admin.role} ${result.admin.email} in ${target}.`);
  } else {
    console.error(`admin:create: not created: ${result.errors.join("; ")}`);
    exitCode = 1;
  }
} catch (e) {
  console.error(`admin:create: failed (${e instanceof Error ? e.name : "error"}). Is the database migrated? Try: npm run db:migrate`);
  exitCode = 1;
} finally {
  await db.$disconnect();
  lines.close();
}
process.exit(exitCode);

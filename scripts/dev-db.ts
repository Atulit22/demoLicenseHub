// A local PostgreSQL for development, built, QA and screenshots, with no installation: it runs the real PostgreSQL
// binaries from the `embedded-postgres` dev dependency in ./.dev-db (git-ignored), applies every migration, seeds the
// reference catalogue and stays running until you stop it (Ctrl+C). The storefront needs a database now (PostgreSQL is
// the runtime catalogue), so `next dev` / `next start` need DATABASE_URL pointing at one (`next build` does not). The URL is printed on start:
//
//   npm run db:dev      (leave it running in its own terminal)
//   npm run dev         (in another terminal)
//
// It also writes DATABASE_URL (and NEXT_PUBLIC_SITE_URL) to ./.env.local, which Next.js loads in development and git ignores.
// Existing values in .env.local are never overwritten, and nothing is written outside it.
//
// Development only: fixed local credentials, loopback only. Never point production at it.

import EmbeddedPostgres from "embedded-postgres";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";

const PORT = Number(process.env.DEV_DB_PORT ?? 54329);
// DEV_DB_DIR: a second, throw-away data directory (e.g. for a Stripe test-mode run) next to the usual one, so the everyday development
// database is never touched. Must start with ".dev-db" (git-ignored); delete the directory afterwards to discard it.
const DIR_NAME = process.env.DEV_DB_DIR ?? ".dev-db";
if (!/^\.dev-db[A-Za-z0-9_-]*$/.test(DIR_NAME)) {
  console.error(`DEV_DB_DIR must be a directory name starting with ".dev-db" (letters, digits, - and _ only), e.g. .dev-db-stripe; got "${DIR_NAME}".`);
  process.exit(1);
}
const DIR = join(process.cwd(), DIR_NAME);
const URL = `postgresql://postgres:postgres@127.0.0.1:${PORT}/licensehub_dev`;

const portOpen = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect({ host: "127.0.0.1", port });
    socket.setTimeout(1000);
    socket.once("connect", () => (socket.destroy(), resolve(true)));
    socket.once("timeout", () => (socket.destroy(), resolve(false)));
    socket.once("error", () => resolve(false));
  });

// A server already running on this data directory (e.g. `db:dev` left open in another terminal) holds
// .dev-db/postmaster.pid; a second postmaster would refuse to start. Report it instead of starting another.
const pidFile = join(DIR, "postmaster.pid");
if (existsSync(pidFile)) {
  const [pid, , , pidPort] = readFileSync(pidFile, "utf8").split(/\r?\n/);
  if (Number(pidPort) === PORT && (await portOpen(PORT))) {
    console.log(`Development database is already running (postmaster PID ${pid}, port ${PORT}); not starting another.\nDATABASE_URL=${URL.replace(/:[^:@]+@/, ":****@")}\nTo stop it: stop the terminal running \`npm run db:dev\` (Ctrl+C), or run\n  node_modules/@embedded-postgres/windows-x64/native/bin/pg_ctl stop -D ${DIR_NAME} -m fast`);
    process.exit(0);
  }
}

// Keep PostgreSQL's log so a failed start reports its reason (embedded-postgres rejects with no error).
const pgLog: string[] = [];
let starting = true;
const keep = (m: unknown) => void (starting && pgLog.push(String(m)));
const server = new EmbeddedPostgres({ databaseDir: DIR, user: "postgres", password: "postgres", port: PORT, persistent: true, initdbFlags: ["--encoding=UTF8", "--locale=C"], onLog: keep, onError: keep });
if (!existsSync(join(DIR, "PG_VERSION"))) await server.initialise();
try {
  await server.start();
} catch (error) {
  const reason = pgLog.join("").split(/\r?\n/).filter((l) => /FATAL|ERROR|HINT|PANIC/.test(l)).join("\n");
  console.error(`PostgreSQL failed to start on port ${PORT} with data directory ${DIR}.\n${reason || (error instanceof Error ? error.message : "No reason was logged.")}`);
  process.exit(1);
}
starting = false; // stop buffering once running
pgLog.length = 0;
try {
  await server.createDatabase("licensehub_dev");
} catch {
  // already exists
}

/** Adds KEY=value to .env.local only when KEY is not already set there. Returns the keys it added. */
function ensureEnvLocal(values: Record<string, string>): string[] {
  const file = join(process.cwd(), ".env.local");
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  const isSet = (key: string) => text.split("\n").some((line) => line.trim().startsWith(`${key}=`) && line.trim().length > key.length + 1);
  const added = Object.entries(values).filter(([key]) => !isSet(key));
  if (added.length) {
    const lead = text && !text.endsWith("\n") ? "\n" : "";
    writeFileSync(file, `${text}${lead}${added.map(([k, v]) => `${k}=${v}`).join("\n")}\n`);
  }
  return added.map(([key]) => key);
}

const run = (args: string[]) => execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", args, { stdio: "inherit", env: { ...process.env, DATABASE_URL: URL }, shell: process.platform === "win32" });
run(["run", "db:migrate"]);
run(["run", "db:seed"]);
const added = ensureEnvLocal({ DATABASE_URL: URL, NEXT_PUBLIC_SITE_URL: "http://localhost:3000" });
if (added.length) console.log(`Wrote ${added.join(", ")} to .env.local`);
console.log(`\nDevelopment database ready.\nDATABASE_URL=${URL}\nCtrl+C to stop.`);

const stop = async () => {
  await server.stop();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
setInterval(() => {}, 1 << 30);

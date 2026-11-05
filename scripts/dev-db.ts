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
import { join } from "node:path";

const PORT = Number(process.env.DEV_DB_PORT ?? 54329);
const DIR = join(process.cwd(), ".dev-db");
const URL = `postgresql://postgres:postgres@127.0.0.1:${PORT}/licensehub_dev`;

const server = new EmbeddedPostgres({ databaseDir: DIR, user: "postgres", password: "postgres", port: PORT, persistent: true, initdbFlags: ["--encoding=UTF8", "--locale=C"], onLog: () => {}, onError: () => {} });
if (!existsSync(join(DIR, "PG_VERSION"))) await server.initialise();
await server.start();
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

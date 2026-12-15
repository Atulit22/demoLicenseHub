// Checks the deployment environment WITHOUT printing any value: every line is PASS, FAIL or WARNING plus a variable name and fixed wording.
// It reads, it never writes: it does not change a variable, a file or the database, and it never switches COMMERCE_ENABLED on.
//
//   npm run deploy:check-env -- --mode staging    [--site-url https://staging.example.com] [--values-file <path>] [--production-values-file <path>]
//   npm run deploy:check-env -- --mode production [--site-url https://www.example.com]     [--values-file <path>]
//
// Where the values come from: the current process environment, or ONLY the file given with --values-file (so nothing from your shell mixes in).
// Put such a file outside the repository (for example in your temp folder), run the check, and delete it. A file inside the project is
// refused unless its name starts with ".env", because those names are git-ignored. Exit code: 0 no FAIL, 1 at least one FAIL, 2 bad usage.
// Details: docs/NETLIFY.md, "Validating the environment".

import { parse } from "dotenv";
import { existsSync, readFileSync } from "node:fs";
import { basename, relative, resolve, isAbsolute } from "node:path";
import { checkEnv, formatFindings, summarise, type Mode } from "../src/server/deploy/envCheck.ts";

function usage(message: string): never {
  console.error(`deploy:check-env: ${message}\nUsage: npm run deploy:check-env -- --mode <staging|production> [--site-url <https://origin>] [--values-file <path outside the repository>]`);
  process.exit(2);
}

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const mode = flag("--mode");
if (mode !== "staging" && mode !== "production") usage("--mode must be staging or production");
for (const a of args) if (a.startsWith("--") && !["--mode", "--site-url", "--values-file", "--production-values-file"].includes(a)) usage(`unknown option ${a}`);

let env: Record<string, string | undefined> = process.env;
let source = "the current process environment";
const file = flag("--values-file");
if (file !== undefined) {
  const path = resolve(file);
  const inside = !relative(process.cwd(), path).startsWith("..") && !isAbsolute(relative(process.cwd(), path));
  if (inside && !basename(path).startsWith(".env")) usage("a values file inside the project must be named .env* (git-ignored); keep it outside the repository instead");
  if (!existsSync(path)) usage("the values file does not exist");
  env = parse(readFileSync(path));
  source = "the values file you named (the shell environment was ignored)";
}

let productionEnv: Record<string, string | undefined> | undefined;
const prodFile = flag("--production-values-file");
if (prodFile !== undefined) {
  if (mode !== "staging") usage("--production-values-file only applies to --mode staging (it proves staging shares nothing with production)");
  if (!existsSync(resolve(prodFile))) usage("the production values file does not exist");
  productionEnv = parse(readFileSync(resolve(prodFile)));
}

const findings = checkEnv(env, mode as Mode, { expectedSiteUrl: flag("--site-url"), productionEnv });
const n = summarise(findings);
console.log(`Tresbizz deployment environment check, ${mode} mode, from ${source}.\nNo value is printed. Nothing was changed.\n`);
console.log(formatFindings(findings));
console.log(`\n${n.pass} PASS, ${n.warning} WARNING, ${n.fail} FAIL`);
console.log(n.fail ? "RESULT: FAIL: fix every FAIL line before deploying." : n.warning ? "RESULT: no FAIL. Read each WARNING and decide; a PASS list is not proof the services work (docs/NETLIFY.md section 8)." : "RESULT: PASS");
process.exit(n.fail ? 1 : 0);

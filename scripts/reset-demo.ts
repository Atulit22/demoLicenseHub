// Demo reset: removes the demo catalogue, the synthetic licence keys and the demo customer. Nothing else. Procedure: docs/DEMO.md.
//
//   npm run db:reset-demo -- --database <name> [--customer-email <email>] [--allow-remote] [--dry-run]
//
// Same target guards as db:seed-demo. It additionally refuses, and changes nothing, when the database holds non-demo data or when a demo product
// has been ordered (then drop and re-create the demo database). Administrator accounts and the append-only audit log are never touched.

import { config } from "dotenv";

config({ path: ".env.local", quiet: true });
config({ quiet: true });

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const has = (name: string) => process.argv.includes(`--${name}`);
function fail(message: string): never {
  console.error(`db:reset-demo: ${message}`);
  process.exit(1);
}

const { checkCustomerEmail, evaluateDemoTarget } = await import("../src/server/demo/demoSafety.ts");
const { normalizeEmail } = await import("../src/server/auth/policy.ts");

const target = evaluateDemoTarget(process.env, { database: arg("database"), allowRemote: has("allow-remote") }, { needsEncryptionKey: false });
const customerEmail = normalizeEmail(arg("customer-email") ?? "demo.customer@example.test");
const errors = [...target.errors];
if (!customerEmail.ok) errors.push(`--customer-email: ${customerEmail.errors.join("; ")}`);
else {
  const problem = checkCustomerEmail(customerEmail.value);
  if (problem) errors.push(problem);
}
if (errors.length || !customerEmail.ok) fail(`refusing to run:\n  - ${errors.join("\n  - ")}`);

console.log(`db:reset-demo: target database "${target.dbName}" on ${target.host}${has("dry-run") ? " (dry run)" : ""}`);
const { getDb } = await import("../src/server/db/prisma.ts");
const { resetDemoData, findForeignData } = await import("../src/server/repositories/demoData.ts");
const db = getDb();
try {
  if (has("dry-run")) {
    const foreign = await findForeignData(db);
    console.log(foreign.length ? `  would REFUSE: ${foreign.join("; ")}` : "  the database holds only demo data; a real run would remove the demo catalogue, keys and customer");
  } else {
    const result = await resetDemoData(db, [customerEmail.value]);
    if (!result.ok) fail(result.reason);
    console.log(`  removed: ${Object.entries(result.removed).map(([k, v]) => `${k}=${v}`).join(", ")}`);
    console.log("  administrator accounts and the audit log were left as they are. Run db:seed-demo to rebuild the demo data.");
  }
} finally {
  await db.$disconnect();
}

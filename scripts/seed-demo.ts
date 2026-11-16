// Demo seed: dummy catalogue, synthetic licence keys, a verified demo customer and a super administrator, for a CLIENT DEMONSTRATION
// environment (its own database, Stripe TEST mode). Never production. Full procedure: docs/DEMO.md.
//
//   npm run db:seed-demo -- --database <name> --admin-email <email> [--customer-email <email>] [--allow-remote] [--dry-run]
//
// Safety (src/server/demo/demoSafety.ts, tested in demoSafety.test.ts), enforced BEFORE any connection is opened:
//   - the database NAME must contain "demo", must not look like production, and must be typed back with --database;
//   - NODE_ENV=production, a Stripe LIVE key, and the fake payment provider on a non-local site are refused;
//   - a database that is not on this machine needs --allow-remote;
//   - ENCRYPTION_KEY must already be set (the SAME value the demo site uses). It is never generated, printed or written to a file;
//   - the customer email must be on a reserved domain (example.*, .test, .invalid) so no real person is ever emailed;
//   and, once connected, the seed refuses a database that holds real customers, their orders, or non-demo licence stock.
// Passwords are random (24 characters, crypto.randomInt), printed ONCE to this terminal and stored only as hashes. Re-running is safe:
// existing rows are kept, missing ones added, existing passwords are not changed. Administrators must enrol two-step verification at first sign-in.

import { config } from "dotenv";

config({ path: ".env.local", quiet: true });
config({ quiet: true });

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const has = (name: string) => process.argv.includes(`--${name}`);
function fail(message: string): never {
  console.error(`db:seed-demo: ${message}`);
  process.exit(1);
}

const { checkCustomerEmail, DEMO_ADMIN_NAME, DEMO_PRODUCTS, evaluateDemoTarget, generateDemoPassword } = await import("../src/server/demo/demoSafety.ts");
const { normalizeEmail } = await import("../src/server/auth/policy.ts");

const target = evaluateDemoTarget(process.env, { database: arg("database"), allowRemote: has("allow-remote") });
const adminEmail = normalizeEmail(arg("admin-email"));
const customerEmail = normalizeEmail(arg("customer-email") ?? "demo.customer@example.test");
const errors = [...target.errors];
if (!adminEmail.ok) errors.push(`--admin-email: ${adminEmail.errors.join("; ")}`);
if (!customerEmail.ok) errors.push(`--customer-email: ${customerEmail.errors.join("; ")}`);
else {
  const problem = checkCustomerEmail(customerEmail.value);
  if (problem) errors.push(problem);
}
if (errors.length || !adminEmail.ok || !customerEmail.ok) fail(`refusing to run:\n  - ${errors.join("\n  - ")}`);
for (const w of target.warnings) console.warn(`db:seed-demo: warning: ${w}`);

console.log(`db:seed-demo: target database "${target.dbName}" on ${target.host}${has("dry-run") ? " (dry run: nothing will be written)" : ""}`);
if (has("dry-run")) {
  console.log(`  would create: super administrator ${adminEmail.value}, verified customer ${customerEmail.value}, ${DEMO_PRODUCTS.length} products, ${DEMO_PRODUCTS.reduce((n, p) => n + p.keys, 0)} synthetic keys`);
  process.exit(0);
}

const { getDb } = await import("../src/server/db/prisma.ts");
const { createAdminAccount } = await import("../src/server/auth/admin.ts");
const { hashNewPassword } = await import("../src/server/auth/password.ts");
const { ensureDemoCustomer, findForeignData, seedDemoCatalogue } = await import("../src/server/repositories/demoData.ts");

const encryptionKey = Buffer.from(process.env.ENCRYPTION_KEY ?? "", "base64");
const db = getDb();
const now = new Date();
const report: string[] = [];
const secrets: string[] = [];
try {
  const foreign = await findForeignData(db);
  if (foreign.length) fail(`this database is not a demo database (${foreign.join("; ")}); nothing was written`);

  const adminPassword = generateDemoPassword();
  const admin = await createAdminAccount({ db, now }, { email: adminEmail.value, name: DEMO_ADMIN_NAME, password: adminPassword, role: "super_admin" });
  if (admin.ok) {
    report.push(`administrator created: ${adminEmail.value}`);
    secrets.push(`Administrator  ${adminEmail.value}  /  ${adminPassword}   (two-step verification is enrolled at first sign-in)`);
  } else if ("duplicate" in admin) report.push(`administrator already exists: ${adminEmail.value} (password unchanged)`);
  else fail(`administrator not created: ${admin.errors.join("; ")}`);

  const customerPassword = generateDemoPassword();
  const created = await ensureDemoCustomer(db, { customerEmail: customerEmail.value, customerPasswordHash: await hashNewPassword(customerPassword), now });
  if (created) {
    report.push(`verified customer created: ${customerEmail.value}`);
    secrets.push(`Customer       ${customerEmail.value}  /  ${customerPassword}`);
  } else report.push(`customer already exists: ${customerEmail.value} (password unchanged)`);

  report.push(...(await seedDemoCatalogue(db, { encryptionKey })));
} finally {
  await db.$disconnect();
}

console.log(report.map((l) => `  ${l}`).join("\n"));
if (secrets.length) console.log(`\n  SHOWN ONCE: copy these into your password manager now. They are not stored anywhere else.\n${secrets.map((s) => `  ${s}`).join("\n")}\n`);

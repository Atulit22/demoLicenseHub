// Verifies a RESTORED database (the monthly restore drill in docs/OPERATIONS.md and docs/BACKUP-RESTORE.md). READ-ONLY: it never writes, and it
// never prints a licence key, the encryption key or the database credentials.
//
//   DATABASE_URL=<the restored, disposable database> ENCRYPTION_KEY=<the production key> npm run restore:verify
//   npm run restore:verify -- --expect-orders 1234 --expect-keys 5600     (optional: the counts the source database had when the dump was taken)
//   --sample N decrypts N keys instead of 5 (a drill on a small database should use --sample 100000: every key).
//
// Checks: (1) every migration in prisma/migrations is applied and none failed; (2) the application's own integrity invariants hold (the same ones the
// hourly checkIntegrity job runs); (3) key custody: a sample of stored licence keys decrypts with ENCRYPTION_KEY and each decrypted key reproduces its
// stored fingerprint, which proves BOTH that the restored ciphertext is intact and that you hold the right key; (4) row counts, compared with the
// expected ones when given. Exit 0 = every check passed, 1 = a check failed, 2 = bad usage or no connection.

import { readdirSync } from "node:fs";
import { config } from "dotenv";

config({ path: ".env.local", quiet: true });
config({ quiet: true });

const arg = (n: string) => (process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1] : undefined);
const out: string[] = [];
let failed = 0;
const row = (level: "PASS" | "FAIL" | "INFO", msg: string) => { out.push(`${level.padEnd(4)}  ${msg}`); if (level === "FAIL") failed++; };
const done = (code: number): never => { console.log(out.join("\n")); process.exit(code); };

const url = process.env.DATABASE_URL;
if (!url) { row("FAIL", "DATABASE_URL is not set"); done(2); }
try { const u = new URL(url!); row("INFO", `database: ${u.hostname}${u.port ? `:${u.port}` : ""}${u.pathname} (credentials never shown)`); } catch { row("FAIL", "DATABASE_URL is not a valid URL"); done(2); }
const keyB64 = process.env.ENCRYPTION_KEY ?? "";
const key = Buffer.from(keyB64, "base64");
if (key.length !== 32) { row("FAIL", "ENCRYPTION_KEY must be the 32-byte, base64-encoded production key"); done(2); }

const { getDb } = await import("../src/server/db/prisma.ts");
const { findIntegrityViolations } = await import("../src/server/repositories/integrity.ts");
const { decryptSecret, fingerprintSecret } = await import("../src/server/commerce/security.ts");
const db = getDb();
try {
  // (1) migrations
  const expected = readdirSync("prisma/migrations", { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  const applied = await db.$queryRaw<{ migration_name: string; finished_at: Date | null; rolled_back_at: Date | null }[]>`SELECT migration_name, finished_at, rolled_back_at FROM "_prisma_migrations"`;
  const ok = new Set(applied.filter((m) => m.finished_at && !m.rolled_back_at).map((m) => m.migration_name));
  const missing = expected.filter((m) => !ok.has(m));
  const unfinished = applied.filter((m) => !m.finished_at || m.rolled_back_at).map((m) => m.migration_name);
  row(missing.length === 0 && unfinished.length === 0 ? "PASS" : "FAIL", `migrations: ${ok.size} applied of ${expected.length} in the repository${missing.length ? `; MISSING ${missing.join(", ")}` : ""}${unfinished.length ? `; UNFINISHED ${unfinished.join(", ")}` : ""}`);

  // (2) integrity invariants
  const violations = await findIntegrityViolations(db);
  row(violations.length === 0 ? "PASS" : "FAIL", violations.length === 0 ? "integrity: every invariant holds" : `integrity: ${violations.map((v) => `${v.check.key} (${v.ids.length})`).join(", ")}`);

  // (3) key custody
  const sample = await db.$queryRaw<{ id: string; keyCiphertext: string; keyFingerprint: string }[]>`SELECT id, "keyCiphertext", "keyFingerprint" FROM "LicenceInventory" ORDER BY "createdAt", id LIMIT ${Number(arg("sample") ?? 5)}`;
  if (sample.length === 0) row("INFO", "key custody: no licence key in this database, so nothing could be decrypted (this proves nothing about the key)");
  else {
    let good = 0;
    for (const s of sample) {
      try { if (fingerprintSecret(decryptSecret(s.keyCiphertext, key), key) === s.keyFingerprint) good++; } catch { /* counted as failed */ }
    }
    row(good === sample.length ? "PASS" : "FAIL", `key custody: ${good} of ${sample.length} sampled keys decrypt with this ENCRYPTION_KEY and reproduce their stored fingerprint`);
  }

  // (4) counts
  const count = async (sql: string): Promise<number> => Number((await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM ${sql}`))[0].n);
  const counts = { orders: await count(`"Order"`), payments: await count(`"Payment"`), refunds: await count(`"Refund"`), keys: await count(`"LicenceInventory"`), assignments: await count(`"LicenceAssignment"`), customers: await count(`"Customer"`), emails: await count(`"EmailOutbox"`), audit: await count(`"AdminAuditLog"`) };
  row("INFO", `counts: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(", ")}`);
  for (const [name, actual] of [["orders", counts.orders], ["keys", counts.keys]] as const) {
    const want = arg(`expect-${name}`);
    if (want !== undefined) row(Number(want) === actual ? "PASS" : "FAIL", `${name}: ${actual} restored, ${want} expected`);
  }
} catch (e) {
  row("FAIL", `could not read the database: ${e instanceof Error ? e.message.replace(url!, "<hidden>").slice(0, 160) : "unknown error"}`);
} finally {
  await db.$disconnect().catch(() => undefined);
}
done(failed ? 1 : 0);

// The administrator bootstrap command (scripts/create-admin.ts), run as a real child process against a real
// PostgreSQL: it creates exactly the requested role, hashes the password, refuses to run unconfirmed or twice,
// and never prints the password.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { after, before, test } from "node:test";
import { verifyPassword } from "../commerce/security";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";

let t: TestDatabase;
before(async () => {
  t = await startTestDatabase();
});
after(async () => {
  await t.stop();
});

const PASSWORD = "bootstrap passphrase 2030";

function run(args: string[], stdin: string, env: Record<string, string | undefined> = {}): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--import", "./scripts/register-alias.mjs", "scripts/create-admin.ts", ...args], {
      cwd: process.cwd(),
      env: { ...process.env, DATABASE_URL: t.url, ...env },
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => resolve({ code: code ?? -1, out }));
    child.stdin.end(stdin);
  });
}

test("creates exactly the requested role, stores only a scrypt hash, and never prints the password", async () => {
  const res = await run(["--email", "Boss@Example.test", "--name", "Boss Person", "--role", "super_admin", "--password-stdin", "--yes"], `${PASSWORD}\n`);
  assert.equal(res.code, 0, res.out);
  assert.match(res.out, /Created super_admin boss@example\.test/);
  for (const secret of [PASSWORD, "scrypt$"]) assert.equal(res.out.includes(secret), false);
  assert.equal(res.out.includes("postgres:postgres"), false); // no credentials in the target description
  const rows = (await t.sql(`SELECT email, role, status, "passwordHash" FROM "AdminUser"`)).rows;
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].email, rows[0].role, rows[0].status], ["boss@example.test", "super_admin", "active"]);
  assert.equal(await verifyPassword(PASSWORD, rows[0].passwordHash), true);
  assert.equal(rows[0].passwordHash.includes(PASSWORD), false);
  assert.equal((await t.sql(`SELECT count(*)::int c FROM "Customer"`)).rows[0].c, 0); // never touches customers
});

test("refuses a duplicate, a weak password, a bad role, an unconfirmed run and a missing database; creates nothing", async () => {
  const base = ["--email", "second@example.test", "--name", "Second", "--role", "admin", "--password-stdin"];
  const before = (await t.sql(`SELECT count(*)::int c FROM "AdminUser"`)).rows[0].c;
  const dup = await run(["--email", "boss@example.test", "--name", "Dup", "--role", "admin", "--password-stdin", "--yes"], `${PASSWORD}\n`);
  assert.notEqual(dup.code, 0);
  assert.match(dup.out, /already exists/);
  const weak = await run([...base, "--yes"], "short\n");
  assert.notEqual(weak.code, 0);
  assert.match(weak.out, /at least 12/);
  assert.equal(weak.out.includes("short\n"), false);
  const badRole = await run(["--email", "x@example.test", "--name", "X", "--role", "root", "--password-stdin", "--yes"], `${PASSWORD}\n`);
  assert.notEqual(badRole.code, 0);
  const unconfirmed = await run(base, `${PASSWORD}\n`); // no --yes and no terminal: it must not proceed
  assert.notEqual(unconfirmed.code, 0);
  assert.match(unconfirmed.out, /confirm/);
  const nodb = await run([...base, "--yes"], `${PASSWORD}\n`, { DATABASE_URL: "" });
  assert.notEqual(nodb.code, 0);
  const noPassword = await run([...base, "--yes"], "");
  assert.notEqual(noPassword.code, 0);
  assert.equal((await t.sql(`SELECT count(*)::int c FROM "AdminUser"`)).rows[0].c, before);
});

test("a plain admin can be created too, and the seed command never creates one", async () => {
  const res = await run(["--email", "ops@example.test", "--name", "Ops", "--role", "admin", "--password-stdin", "--yes"], `${PASSWORD}\n`);
  assert.equal(res.code, 0, res.out);
  assert.equal((await t.sql(`SELECT role FROM "AdminUser" WHERE email='ops@example.test'`)).rows[0].role, "admin");
  const seed = (await import("node:fs")).readFileSync("scripts/seed-commerce.ts", "utf8");
  assert.equal(/adminUser|createAdmin|passwordHash/i.test(seed), false);
});

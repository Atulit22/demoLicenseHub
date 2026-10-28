// Upgrading an ALREADY-SEEDED, already-used Phase 4 database to the authentication schema: existing data is
// preserved, the 38 reference products are untouched, legacy emails are lower-cased, and the seed stays idempotent.
// Also: from a clean database the full migration list applies (that is every other integration test's start).

import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { loadApprovedCatalogue } from "../../lib/catalogue/approved";
import { planCatalogueSync } from "../commerce/catalogueSync";
import { migrationNames, startTestDatabase, type TestDatabase } from "../testing/testdb";
import { seedReferenceCatalogue } from "./catalogueSeed";
import { seedLegacyCatalogue } from "../testing/legacySeed";

let t: TestDatabase;
before(async () => {
  t = await startTestDatabase({ migrate: false });
});
after(async () => {
  await t.stop();
});

test("upgrading a seeded phase-4 database keeps every row, lower-cases legacy emails, and leaves the seed idempotent", async () => {
  const all = migrationNames();
  const auth = all.findIndex((n) => n.endsWith("_auth_foundation"));
  assert.ok(auth > 0, "the auth migration is after the phase-4 migrations");
  await t.migrate(all.slice(0, auth));

  const plan = planCatalogueSync(loadApprovedCatalogue(join(process.cwd(), "data", "catalogue", "approved"))!);
  await seedLegacyCatalogue((q, v) => t.sql(q, v), plan); // the old schema has no new columns yet
  await t.sql(`INSERT INTO "Customer"(id,email,name,"updatedAt") VALUES ('legacy-1','Legacy.Person@Example.TEST','Legacy', now())`);
  await t.sql(`INSERT INTO "Address"(id,"customerId",kind,name,line1,city,"countryCode","updatedAt") VALUES ('addr-1','legacy-1','billing','Legacy','1 St','City','XX', now())`);
  const counts = async () => (await t.sql(`SELECT (SELECT count(*) FROM "ProductVariant")::int v, (SELECT count(*) FROM "Publisher")::int p, (SELECT count(*) FROM "ProductFamily")::int f, (SELECT count(*) FROM "VariantPrice")::int pr, (SELECT count(*) FROM "Address")::int a`)).rows[0];
  const before = await counts();
  assert.equal(before.v, 54);

  await t.migrate(all.slice(auth)); // the upgrade
  assert.deepEqual(await counts(), before);
  assert.equal((await t.sql(`SELECT email FROM "Customer" WHERE id='legacy-1'`)).rows[0].email, "legacy.person@example.test");
  assert.equal((await t.sql(`SELECT "passwordHash","emailVerifiedAt","passwordChangedAt" FROM "Customer" WHERE id='legacy-1'`)).rows[0].passwordHash, null); // no password invented
  for (const table of ["AdminUser", "AuthSession", "EmailVerificationToken", "PasswordResetToken"]) assert.equal((await t.sql(`SELECT count(*)::int c FROM "${table}"`)).rows[0].c, 0, table);

  // the seed still does nothing the second time, and still creates no accounts
  await seedReferenceCatalogue(t.db, plan);
  assert.deepEqual(await counts(), before);
  assert.equal((await t.sql(`SELECT count(*)::int c FROM "Customer"`)).rows[0].c, 1);
  assert.equal((await t.sql(`SELECT count(*)::int c FROM "VariantPrice" WHERE "sellingPriceCents" IS NOT NULL`)).rows[0].c, 0);
  assert.equal((await t.sql(`SELECT count(*)::int c FROM "LicenceInventory"`)).rows[0].c, 0);
  // the legacy account is the one account for that address: registering the same email in another case collides
  await assert.rejects(t.sql(`INSERT INTO "Customer"(id,email,"updatedAt") VALUES ('dup','legacy.person@example.test', now())`), /Customer_email_key/);
});

// Upgrading an ALREADY-SEEDED, already-used Phase 5 database to the administration schema (the audit log). The
// migration is additive: every existing row is untouched, the audit table starts empty, no administrator, price,
// supplier or licence is created, and the 38 reference products stay reference-only. A fresh database applies the
// whole chain (every other integration test starts that way).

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

test("upgrading a used phase-5 database adds only an empty, append-only audit table and four indexes", async () => {
  const all = migrationNames();
  const idx = all.findIndex((n) => n.endsWith("_admin_audit"));
  assert.ok(idx > 0, "the admin migration comes after the phase-5 migrations");
  await t.migrate(all.slice(0, idx));

  await seedLegacyCatalogue((q, v) => t.sql(q, v), planCatalogueSync(loadApprovedCatalogue(join(process.cwd(), "data", "catalogue", "approved"))!)); // the old schema has no new columns yet
  await t.sql(`INSERT INTO "Customer"(id,email,name,"updatedAt") VALUES ('c1','person@example.test','Person', now())`);
  await t.sql(`INSERT INTO "AdminUser"(id,email,name,"passwordHash",role,"updatedAt") VALUES ('a1','ops@example.test','Ops','h','super_admin', now())`);
  const snapshot = async () =>
    (await t.sql(`SELECT (SELECT count(*) FROM "ProductVariant")::int v, (SELECT count(*) FROM "Publisher")::int p, (SELECT count(*) FROM "VariantPrice")::int pr, (SELECT count(*) FROM "Customer")::int c, (SELECT count(*) FROM "AdminUser")::int a, (SELECT count(*) FROM "Supplier")::int s, (SELECT count(*) FROM "LicenceInventory")::int l, (SELECT count(*) FROM "ProductVariant" WHERE origin='reference' AND status='inactive')::int ref`)).rows[0];
  const before = await snapshot();
  assert.deepEqual([before.v, before.ref], [54, 54]);

  await t.migrate(all.slice(idx));
  assert.deepEqual(await snapshot(), before);
  assert.equal((await t.sql(`SELECT count(*)::int c FROM "AdminAuditLog"`)).rows[0].c, 0);

  const indexes = (await t.sql(`SELECT indexname FROM pg_indexes WHERE tablename IN ('Customer','Order','Payment','LicenceInventory','AdminAuditLog') AND indexname LIKE '%createdAt%' OR indexname LIKE 'LicenceInventory_status%' OR indexname LIKE 'AdminAuditLog_%'`)).rows.map((r) => r.indexname as string);
  for (const name of ["Customer_createdAt_idx", "Order_createdAt_idx", "Payment_createdAt_idx", "LicenceInventory_status_idx", "AdminAuditLog_createdAt_id_idx", "AdminAuditLog_adminId_createdAt_idx", "AdminAuditLog_entityType_entityId_idx", "AdminAuditLog_action_idx"]) assert.ok(indexes.includes(name), name);

  // append-only, bounded, object metadata
  await t.sql(`INSERT INTO "AdminAuditLog"(id,"adminId","adminEmail",action,"entityType") VALUES ('x1','a1','ops@example.test','product.update','ProductVariant')`);
  await assert.rejects(t.sql(`UPDATE "AdminAuditLog" SET action='tampered'`), /append-only/);
  await assert.rejects(t.sql(`DELETE FROM "AdminAuditLog"`), /append-only/);
  await assert.rejects(t.sql(`INSERT INTO "AdminAuditLog"(id,"adminId","adminEmail",action,"entityType") VALUES ('x2','a1','e','','T')`), /AdminAuditLog_shape/);
  await assert.rejects(t.sql(`INSERT INTO "AdminAuditLog"(id,"adminId","adminEmail",action,"entityType",metadata) VALUES ('x3','a1','e','a','T','[1]')`), /AdminAuditLog_shape/);
  assert.equal((await t.sql(`SELECT count(*)::int c FROM "AdminAuditLog"`)).rows[0].c, 1);

  // the seed is still idempotent and still invents nothing commercial
  await seedReferenceCatalogue(t.db, planCatalogueSync(loadApprovedCatalogue(join(process.cwd(), "data", "catalogue", "approved"))!));
  const after_ = await snapshot();
  assert.deepEqual([after_.v, after_.pr, after_.s, after_.l, after_.ref], [54, 0, 0, 0, 54]);
});

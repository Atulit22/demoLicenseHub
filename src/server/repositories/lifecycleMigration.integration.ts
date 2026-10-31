// Migration 20261106000000_lifecycle_integrity validates two constraints that were added NOT VALID. Against a database that already
// holds data it must (a) succeed when the data is clean and (b) FAIL, changing nothing, when a row breaks a rule, never pass it silently.

import assert from "node:assert/strict";
import { test } from "node:test";
import { migrationNames, startTestDatabase } from "../testing/testdb";
import { createVariant } from "../testing/fixtures";

const BEFORE = "20261105000000_inventory_integrity";
const TARGET = "20261106000000_lifecycle_integrity";
const upTo = (name: string) => migrationNames().filter((n) => n <= name);

async function populated(withBadRow: boolean) {
  const t = await startTestDatabase({ migrate: false });
  await t.migrate(upTo("20261104000000_fulfilment_events"));
  const v = await createVariant(t.db, { key: "mig" });
  await t.sql(`INSERT INTO "LicenceInventory"(id,"variantId","keyCiphertext","keyFingerprint","updatedAt") VALUES ('k-ok',$1,'ct','fp-ok', now())`, [v.id]);
  if (withBadRow) {
    // a key marked delivered with no order line and no assignment: an impossible state that the old schema allowed
    await t.sql(`INSERT INTO "LicenceInventory"(id,"variantId","keyCiphertext","keyFingerprint",status,"updatedAt") VALUES ('k-bad',$1,'ct','fp-bad','delivered', now())`, [v.id]);
  }
  await t.migrate(upTo(BEFORE));
  return t;
}

test("the lifecycle migration validates cleanly over a populated database and installs the triggers", async () => {
  const t = await populated(false);
  try {
    await t.migrate(upTo(TARGET));
    const open = await t.sql(`SELECT conname FROM pg_constraint WHERE contype='c' AND NOT convalidated AND conrelid::regclass::text = '"LicenceInventory"'`);
    assert.deepEqual(open.rows, []);
    const triggers = await t.sql(`SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgname IN ('LicenceInventory_lifecycle_guard','LicenceAssignment_consistency_guard') ORDER BY 1`);
    assert.equal(triggers.rows.length, 2);
    assert.equal((await t.sql(`SELECT COUNT(*)::int n FROM "LicenceInventory"`)).rows[0].n, 1, "no data was changed");
  } finally {
    await t.stop();
  }
});

test("the lifecycle migration refuses a database that already holds a corrupt licence row, and changes nothing", async () => {
  const t = await populated(true);
  try {
    await assert.rejects(t.migrate(upTo(TARGET)), /sold_has_item|violated by some row/i);
    const stillOpen = await t.sql(`SELECT conname FROM pg_constraint WHERE contype='c' AND NOT convalidated AND conrelid::regclass::text = '"LicenceInventory"' ORDER BY 1`);
    assert.deepEqual(stillOpen.rows.map((r) => r.conname), ["LicenceInventory_available_is_free", "LicenceInventory_sold_has_item"], "nothing was validated");
    const triggers = await t.sql(`SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgname IN ('LicenceInventory_lifecycle_guard','LicenceAssignment_consistency_guard')`);
    assert.equal(triggers.rows.length, 0, "no trigger was installed");
    // and the offending row can be found with the query in the migration header
    const found = await t.sql(`SELECT id FROM "LicenceInventory" WHERE status IN ('assigned','delivered') AND "reservedForOrderItemId" IS NULL`);
    assert.deepEqual(found.rows.map((r) => r.id), ["k-bad"]);
  } finally {
    await t.stop();
  }
});

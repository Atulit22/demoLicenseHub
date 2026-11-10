// Migration 20261116000000_coupon_redemption_first_order_snapshot over a database that ALREADY holds redemptions: it must add one nullable
// column, change no data (existing rows stay NULL = unknown, nothing is inferred), and leave an older application version able to keep
// writing redemptions. Each test builds its own throw-away PostgreSQL (src/server/testing/testdb.ts); nothing else is touched.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { couponUsage } from "../repositories/coupons";
import { migrationNames, startTestDatabase } from "../testing/testdb";

const TARGET = "20261116000000_coupon_redemption_first_order_snapshot";
const BEFORE = migrationNames().filter((n) => n < TARGET);

async function legacyDatabase() {
  const t = await startTestDatabase({ migrate: false });
  await t.migrate(BEFORE);
  await t.sql(`INSERT INTO "Customer"(id, email, "updatedAt") VALUES ('cus','a@b.cd', now())`);
  const order = (id: string) => t.sql(`INSERT INTO "Order"(id,"orderNumber","customerId",currency,"subtotalCents","discountCents","taxCents","totalCents","taxBasis","billingAddress","updatedAt") VALUES ($1,$1,'cus','EUR',1000,100,0,900,'rule:x','{}', now())`, [id]);
  await t.sql(`INSERT INTO "Coupon"(id, code, kind, "percentBps", "firstOrderOnly", "updatedAt") VALUES ('c-first','WELCOME','percent',1000,true, now()), ('c-plain','SAVE','percent',1000,false, now())`);
  await order("o1");
  await order("o2");
  // two redemptions written by the application before the column existed
  await t.sql(`INSERT INTO "CouponRedemption"(id,"couponId","orderId","customerId",code,"discountCents",currency) VALUES ('r1','c-first','o1','cus','WELCOME',100,'EUR'), ('r2','c-plain','o2','cus','SAVE',100,'EUR')`);
  return t;
}

test("the migration adds one nullable column and nothing else; no row is rewritten or guessed", async () => {
  const sql = readFileSync(join(process.cwd(), "prisma", "migrations", TARGET, "migration.sql"), "utf8").replace(/^--.*$/gm, "").trim();
  assert.equal(sql, 'ALTER TABLE "CouponRedemption" ADD COLUMN "firstOrderSnapshot" BOOLEAN;');

  const t = await legacyDatabase();
  try {
    const before = (await t.sql(`SELECT id, code, "discountCents" FROM "CouponRedemption" ORDER BY id`)).rows;
    await t.migrate(migrationNames().filter((n) => n <= TARGET));
    const col = (await t.sql(`SELECT is_nullable, column_default FROM information_schema.columns WHERE table_name = 'CouponRedemption' AND column_name = 'firstOrderSnapshot'`)).rows;
    assert.deepEqual(col, [{ is_nullable: "YES", column_default: null }], "nullable, no default");
    assert.deepEqual((await t.sql(`SELECT id, code, "discountCents" FROM "CouponRedemption" ORDER BY id`)).rows, before, "no existing data changed");
    assert.deepEqual((await t.sql(`SELECT id, "firstOrderSnapshot" FROM "CouponRedemption" ORDER BY id`)).rows, [{ id: "r1", firstOrderSnapshot: null }, { id: "r2", firstOrderSnapshot: null }], "existing rows are UNKNOWN, not inferred");
  } finally {
    await t.stop();
  }
});

test("after the migration: legacy rows keep their old classification, new rows carry a proven one, an older writer still works", async () => {
  const t = await legacyDatabase();
  try {
    await t.migrate(migrationNames().filter((n) => n <= TARGET));
    // legacy row (NULL), coupon flag on: counts, as it always did
    assert.equal((await couponUsage(t.db, "c-first", "cus")).customerLiveFirstOrderOrders, 1);
    // legacy row, coupon flag later turned off: unknown history, so it no longer counts (stated ambiguity, docs/CHECKOUT.md)
    await t.sql(`UPDATE "Coupon" SET "firstOrderOnly" = false WHERE id = 'c-first'`);
    assert.equal((await couponUsage(t.db, "c-first", "cus")).customerLiveFirstOrderOrders, 0);
    // a row written with a proven snapshot counts whatever the coupon says now
    await t.sql(`UPDATE "CouponRedemption" SET "firstOrderSnapshot" = true WHERE id = 'r1'`);
    assert.equal((await couponUsage(t.db, "c-first", "cus")).customerLiveFirstOrderOrders, 1);
    // a proven "was not a first-order code" does not count even if the coupon is a first-order code now
    await t.sql(`UPDATE "Coupon" SET "firstOrderOnly" = true WHERE id = 'c-plain'`);
    await t.sql(`UPDATE "CouponRedemption" SET "firstOrderSnapshot" = false WHERE id = 'r2'`);
    assert.equal((await couponUsage(t.db, "c-plain", "cus")).customerLiveFirstOrderOrders, 1, "only r1 counts");
    // an older application version (does not name the column) keeps working: its row is simply unknown
    await t.sql(`INSERT INTO "Order"(id,"orderNumber","customerId",currency,"subtotalCents","discountCents","taxCents","totalCents","taxBasis","billingAddress","updatedAt") VALUES ('o3','o3','cus','EUR',1000,100,0,900,'rule:x','{}', now())`);
    await t.sql(`INSERT INTO "CouponRedemption"(id,"couponId","orderId","customerId",code,"discountCents",currency) VALUES ('r3','c-plain','o3','cus','SAVE',100,'EUR')`);
    assert.equal((await t.sql(`SELECT "firstOrderSnapshot" FROM "CouponRedemption" WHERE id = 'r3'`)).rows[0].firstOrderSnapshot, null);
  } finally {
    await t.stop();
  }
});

// Seeding the Tresbizz catalogue into real PostgreSQL: idempotent, both currencies stored, the out-of-stock product cannot be bought, and nothing is
// sellable until the supplier agreement is confirmed (the resale-authorisation gate is not bypassed by default).

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { orderability } from "../commerce/variant";
import { setLogSink } from "../logger";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { getVariantsByIds } from "./products";
import { loadTresbizzCatalogue, seedTresbizzCatalogue } from "./tresbizzCatalogue";

let t: TestDatabase;
before(async () => {
  t = await startTestDatabase();
  setLogSink(() => undefined);
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  await t.reset();
});

const doc = loadTresbizzCatalogue();
const variantsIn = async (currency: string) => {
  const rows = await t.db.productVariant.findMany({ where: { catalogueProductId: { startsWith: "tz-" } }, select: { id: true, catalogueProductId: true } });
  const loaded = await getVariantsByIds(t.db, rows.map((r) => r.id), currency, new Date());
  return new Map(rows.map((r) => [r.catalogueProductId, loaded.find((v) => v.id === r.id)!]));
};

test("seeding creates every product with AED and USD prices, once", async () => {
  const first = await seedTresbizzCatalogue(t.db, doc);
  assert.deepEqual([first.created, first.existing, first.pricesWritten], [20, 0, 38]);
  const again = await seedTresbizzCatalogue(t.db, doc);
  assert.deepEqual([again.created, again.existing, again.pricesWritten], [0, 20, 0], "re-running changes nothing");
  assert.equal(await t.db.productVariant.count({ where: { catalogueProductId: { startsWith: "tz-" } } }), 20);
  const rows = await t.db.variantPrice.findMany({ where: { variant: { catalogueProductId: "tz-windows-11-professional-digital" } }, orderBy: { currency: "asc" } });
  assert.deepEqual(rows.map((r) => [r.currency, r.sellingPriceCents, r.priceBasis, r.taxInclusive]), [["AED", 17500, "licensehub", false], ["USD", 4800, "licensehub", false]]);
});

test("an administrator's later price change survives a re-seed unless --refresh-prices is asked for", async () => {
  await seedTresbizzCatalogue(t.db, doc);
  await t.db.variantPrice.updateMany({ where: { currency: "USD", variant: { catalogueProductId: "tz-windows-11-professional-digital" } }, data: { sellingPriceCents: 4500 } });
  await seedTresbizzCatalogue(t.db, doc);
  assert.equal((await t.db.variantPrice.findFirstOrThrow({ where: { currency: "USD", variant: { catalogueProductId: "tz-windows-11-professional-digital" } } })).sellingPriceCents, 4500);
  await seedTresbizzCatalogue(t.db, doc, { refreshPrices: true });
  assert.equal((await t.db.variantPrice.findFirstOrThrow({ where: { currency: "USD", variant: { catalogueProductId: "tz-windows-11-professional-digital" } } })).sellingPriceCents, 4800);
});

test("by default nothing is orderable until the owner confirms the supplier agreement", async () => {
  await seedTresbizzCatalogue(t.db, doc);
  const usd = await variantsIn("USD");
  for (const v of usd.values()) {
    const o = orderability(v, true);
    assert.equal(o.orderable, false);
    if (!o.orderable) assert.ok(["resale_not_authorised", "out_of_stock"].includes(o.reason), o.reason);
  }
});

test("after the agreement is confirmed 19 products are orderable in USD and in AED, Windows 10 Media Pack is not, and currencies are never mixed", async () => {
  await seedTresbizzCatalogue(t.db, doc, { confirmResaleAgreement: true });
  for (const cur of ["USD", "AED"] as const) {
    const vs = await variantsIn(cur);
    const orderable = [...vs.entries()].filter(([, v]) => orderability(v, true).orderable);
    assert.equal(orderable.length, 19, cur);
    const media = orderability(vs.get("tz-windows-10-professional-media-pack")!, true);
    assert.equal(media.orderable, false, "the out-of-stock, unpriced Media Pack cannot be bought");
    assert.equal(vs.get("tz-windows-10-professional-media-pack")!.availability, "out_of_stock");
    for (const [id, v] of orderable) {
      const o = orderability(v, true);
      if (o.orderable) assert.deepEqual([o.currency, o.taxInclusive], [cur, false], id);
    }
  }
  const eur = await variantsIn("EUR");
  assert.ok([...eur.values()].every((v) => !orderability(v, true).orderable), "no EUR price exists, so nothing is orderable in EUR");
  assert.equal(await t.db.licenceInventory.count(), 0, "no licence keys are stored");
});

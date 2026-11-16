import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { PRIMARY_NAVIGATION } from "../../lib/navigation.config";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { getEffectiveNavigation, parseNavigationBody, resetNavigation, saveNavigation } from "./navigation";

let t: TestDatabase;
before(async () => { t = await startTestDatabase(); });
after(async () => { await t.stop(); });
beforeEach(async () => { await t.reset(); });

const actor = { adminId: "test-admin", adminEmail: "admin@example.test", correlationId: "corr-0001" };
const custom = [{ slug: "tools", label: "Tools", categoryLinks: [], sections: [{ items: [{ label: "A tool", slug: "a-tool" }] }], viewAll: "/products" }];

test("no row = the built-in menus; saving replaces them; restoring returns them; each change is audited", async () => {
  assert.equal((await getEffectiveNavigation(t.db)).source, "built-in");
  assert.equal((await getEffectiveNavigation(t.db)).menus, PRIMARY_NAVIGATION);
  await saveNavigation(t.db, actor, custom);
  const now = await getEffectiveNavigation(t.db);
  assert.equal(now.source, "custom");
  assert.deepEqual(now.menus, custom);
  assert.equal(now.updatedBy, "admin@example.test");
  await saveNavigation(t.db, actor, [{ ...custom[0], label: "Tools 2" }]);
  assert.equal((await getEffectiveNavigation(t.db)).menus[0].label, "Tools 2");
  assert.deepEqual(await resetNavigation(t.db, actor), { reset: true });
  assert.deepEqual(await resetNavigation(t.db, actor), { reset: false });
  assert.equal((await getEffectiveNavigation(t.db)).source, "built-in");
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "navigation.update" } }), 2);
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "navigation.reset" } }), 1);
});

test("a stored value that is not valid is ignored on read, never trusted", async () => {
  await t.db.navigationOverride.create({ data: { id: "default", config: [{ slug: "x", label: "X", viewAll: "https://evil.example" }] as never } });
  assert.equal((await getEffectiveNavigation(t.db)).source, "built-in");
});

test("the request body parser refuses bad menus and extra fields", () => {
  assert.equal(parseNavigationBody({ menus: custom }).ok, true);
  assert.equal(parseNavigationBody({ menus: custom, extra: 1 }).ok, false);
  assert.equal(parseNavigationBody({ menus: [{ ...custom[0], viewAll: "//evil.example" }] }).ok, false);
  assert.equal(parseNavigationBody(null).ok, false);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { AI_CRAWLERS, PRIVATE_PATHS, robotsRules } from "./robotsRules";

test("by default every crawler may read the catalogue and the private paths are disallowed", () => {
  const r = robotsRules({ siteUrl: "https://shop.example.test/", blockAiCrawlers: false });
  assert.deepEqual(r.rules, [{ userAgent: "*", allow: "/", disallow: [...PRIVATE_PATHS] }]);
  assert.equal(r.sitemap, "https://shop.example.test/sitemap.xml");
  for (const p of ["/admin", "/api/", "/account", "/checkout"]) assert.ok(PRIVATE_PATHS.includes(p as never), p);
});

test("blocking AI crawlers adds one rule for them and leaves search engines alone", () => {
  const r = robotsRules({ siteUrl: null, blockAiCrawlers: true });
  assert.ok(Array.isArray(r.rules) && r.rules.length === 2);
  const ai = (r.rules as { userAgent: string | string[]; disallow?: string | string[] }[])[1];
  assert.deepEqual(ai.userAgent, [...AI_CRAWLERS]);
  assert.equal(ai.disallow, "/");
  assert.ok(!AI_CRAWLERS.some((a) => /googlebot$|bingbot/i.test(a) && a !== "Google-Extended"), "search crawlers are not blocked");
  assert.equal("sitemap" in r, false, "no sitemap line without a configured site URL");
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { diagnoseClientAddress } from "./rateLimit";

const h = (o: Record<string, string>) => new Headers(o);

test("diagnosis: the chosen entry is the one the limiter uses; Netlify's client header confirms or contradicts TRUSTED_PROXY_HOPS", () => {
  // one proxy (Netlify's edge) appends the visitor: hops=1 picks the right-most entry, which equals the platform's own header
  const ok = diagnoseClientAddress(h({ "x-forwarded-for": "6.6.6.6, 203.0.113.9", "x-nf-client-connection-ip": "203.0.113.9" }), { TRUSTED_PROXY_HOPS: "1" });
  assert.deepEqual(ok, { hops: 1, forwardedEntries: 2, chosen: "203.0.113.9", platformClientIp: "203.0.113.9", verdict: "matches_platform" });
  // hops set too high: the limiter would trust the client-written entry, and the panel says so
  const wrong = diagnoseClientAddress(h({ "x-forwarded-for": "6.6.6.6, 203.0.113.9", "x-nf-client-connection-ip": "203.0.113.9" }), { TRUSTED_PROXY_HOPS: "2" });
  assert.deepEqual([wrong.chosen, wrong.verdict], ["6.6.6.6", "differs_from_platform"]);
  assert.equal(diagnoseClientAddress(h({ "x-forwarded-for": "203.0.113.9" }), {}).verdict, "no_platform_header");
  assert.deepEqual([diagnoseClientAddress(h({}), {}).verdict, diagnoseClientAddress(h({}), {}).chosen], ["no_forwarded_header", "unknown"]);
});

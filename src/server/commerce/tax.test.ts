import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { calculateTax, isSellable, NO_TAX_RULES, parseTaxConfig } from "./tax";
import { TAX } from "./testkit";

test("with no configured rules every calculation reports 'unconfigured': there is no default rate", () => {
  for (const country of ["XX", "DE", null]) assert.deepEqual(calculateTax({ config: NO_TAX_RULES, country, taxClass: "standard", amountCents: 10_000, amountIncludesTax: false }), { status: "unconfigured" });
  assert.deepEqual(parseTaxConfig(null), NO_TAX_RULES);
});

test("rates come only from configuration: change the rule and the tax changes", () => {
  const at = (rateBps: number) => calculateTax({ config: { rules: [{ id: "r", country: "XX", taxClass: "standard", rateBps }] }, country: "XX", taxClass: "standard", amountCents: 10_000, amountIncludesTax: false });
  assert.deepEqual(at(2500), { status: "calculated", ruleId: "r", rateBps: 2500, netCents: 10_000, taxCents: 2_500, grossCents: 12_500 });
  assert.equal((at(700) as { taxCents: number }).taxCents, 700);
  assert.equal((at(0) as { taxCents: number }).taxCents, 0);
});

test("unknown country, unknown tax class and a missing rule are distinct, non-guessing outcomes", () => {
  const base = { config: TAX, taxClass: "standard" as const, amountCents: 10_000, amountIncludesTax: false };
  assert.deepEqual(calculateTax({ ...base, country: null }), { status: "unknown_country" });
  assert.deepEqual(calculateTax({ ...base, country: "" }), { status: "unknown_country" });
  assert.deepEqual(calculateTax({ ...base, country: "xx" }), { status: "unknown_country" }); // must be upper-case ISO
  assert.deepEqual(calculateTax({ ...base, country: "XX", taxClass: "unknown" }), { status: "unknown_tax_class" });
  assert.deepEqual(calculateTax({ ...base, country: "YY" }), { status: "no_rule" });
  assert.deepEqual(calculateTax({ ...base, country: "XX", taxClass: "reduced" }), { status: "no_rule" });
});

test("tax-inclusive amounts split into net and tax and add back to the same gross, rounding half up", () => {
  const r = calculateTax({ config: TAX, country: "XX", taxClass: "standard", amountCents: 12_500, amountIncludesTax: true });
  assert.deepEqual(r, { status: "calculated", ruleId: "test-xx-standard", rateBps: 2500, netCents: 10_000, taxCents: 2_500, grossCents: 12_500 });
  for (const gross of [1, 99, 1_001, 12_345, 999_999]) {
    const x = calculateTax({ config: TAX, country: "XX", taxClass: "standard", amountCents: gross, amountIncludesTax: true }) as { netCents: number; taxCents: number; grossCents: number };
    assert.equal(x.netCents + x.taxCents, gross);
  }
  assert.equal((calculateTax({ config: TAX, country: "XX", taxClass: "standard", amountCents: 1_001, amountIncludesTax: false }) as { taxCents: number }).taxCents, 250); // 250.25 -> 250
  assert.equal((calculateTax({ config: TAX, country: "XX", taxClass: "standard", amountCents: 1_002, amountIncludesTax: false }) as { taxCents: number }).taxCents, 251); // 250.5 -> 251
});

test("TAX_RULES_JSON is parsed strictly: malformed or ambiguous rules are errors, not tolerated", () => {
  assert.deepEqual(parseTaxConfig('[{"id":"a","country":"XX","taxClass":"standard","rateBps":100}]').rules.length, 1);
  assert.throws(() => parseTaxConfig("not json"), /not valid JSON/);
  assert.throws(() => parseTaxConfig("{}"), /array/);
  assert.throws(() => parseTaxConfig('[{"id":"a","country":"xx","taxClass":"standard","rateBps":100}]'), /country/);
  assert.throws(() => parseTaxConfig('[{"id":"a","country":"XX","taxClass":"unknown","rateBps":100}]'), /taxClass/);
  assert.throws(() => parseTaxConfig('[{"id":"a","country":"XX","taxClass":"standard","rateBps":1.5}]'), /rateBps/);
  assert.throws(() => parseTaxConfig('[{"id":"a","country":"XX","taxClass":"standard","rateBps":20000}]'), /rateBps/);
  assert.throws(() => parseTaxConfig('[{"id":"a","country":"XX","taxClass":"standard","rateBps":1},{"id":"b","country":"XX","taxClass":"standard","rateBps":2}]'), /duplicate/);
});

// ---------- no hard-coded rate anywhere in the application ----------

const SRC = fileURLToPath(new URL("../../", import.meta.url));
const sources = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return n === "data" ? [] : sources(p); // src/data holds test fixtures with made-up prices
    return /\.(ts|tsx)$/.test(n) && !/\.test\.ts$/.test(n) && n !== "testkit.ts" ? [p] : [];
  });
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

test("no source file hard-codes a VAT rate (no 19%, 1900 bps or 0.19)", () => {
  const offenders = sources(SRC).filter((f) => /\b1900\b|\b0\.19\b|\b19\s*%|INTERIM_VAT|\*\s*0\.19|\/\s*1\.19/.test(strip(readFileSync(f, "utf8")))).map((f) => relative(SRC, f));
  assert.deepEqual(offenders, []);
});

// ---------- treatments: uncertain jurisdictions stay closed until confirmed ----------

test("a manual_review country is recognised but never calculated: checkout is refused, and it is not offered as a selling country", () => {
  const config = parseTaxConfig('[{"id":"ae","country":"AE","taxClass":"standard","rateBps":500},{"id":"sa-review","country":"SA","taxClass":"standard","treatment":"manual_review"}]');
  assert.equal(config.rules.find((r) => r.country === "SA")?.rateBps, 0);
  assert.deepEqual(calculateTax({ config, country: "SA", taxClass: "standard", amountCents: 10_000, amountIncludesTax: false }), { status: "manual_review" });
  assert.equal((calculateTax({ config, country: "AE", taxClass: "standard", amountCents: 10_000, amountIncludesTax: false }) as { taxCents: number }).taxCents, 500);
  assert.deepEqual(config.rules.filter(isSellable).map((r) => r.country), ["AE"]);
});

test("a zero_rated_export rule is refused unless the rate is 0 and the tax adviser's confirmation is recorded", () => {
  const rule = (extra: string) => `[{"id":"x","country":"US","taxClass":"standard","treatment":"zero_rated_export",${extra}}]`;
  assert.throws(() => parseTaxConfig(rule('"rateBps":0')), /adviserConfirmed/);
  assert.throws(() => parseTaxConfig(rule('"rateBps":0,"adviserConfirmed":"yes"')), /adviserConfirmed/);
  assert.throws(() => parseTaxConfig(rule('"rateBps":500,"adviserConfirmed":true')), /rateBps 0/);
  const ok = parseTaxConfig(rule('"rateBps":0,"adviserConfirmed":true'));
  assert.deepEqual(calculateTax({ config: ok, country: "US", taxClass: "standard", amountCents: 10_000, amountIncludesTax: false }), { status: "calculated", ruleId: "x", rateBps: 0, netCents: 10_000, taxCents: 0, grossCents: 10_000 });
});

test("an unknown treatment is an error, not silently taxable", () => {
  assert.throws(() => parseTaxConfig('[{"id":"x","country":"US","taxClass":"standard","rateBps":0,"treatment":"exempt-ish"}]'), /treatment/);
});

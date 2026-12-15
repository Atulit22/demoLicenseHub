// Tax abstraction. There is NO built-in rate: the rules come from configuration, and with none configured
// every calculation reports "unconfigured" instead of guessing. Nothing here is a statement of any country's
// VAT or a claim of tax compliance; the information Tresbizz must supply is listed in
// docs/PRODUCTION-COMMERCE-CHECKLIST.md.

import { assertCents, percentOf } from "./money";
import type { TaxClass } from "./variant";

/**
 * How a rule treats a sale:
 *   "taxable"           charge rateBps (the default; what every rule meant before treatments existed).
 *   "zero_rated_export" charge 0% as a zero-rated export. Accepted only with rateBps 0 AND adviserConfirmed=true: the company's tax adviser
 *                       has confirmed the conditions are met for this country (docs/UAE-TAX.md). Without that the configuration is refused.
 *   "manual_review"     the country is recognised but NOT sold to online: checkout is refused and staff handle the enquiry by hand.
 */
export type TaxTreatment = "taxable" | "zero_rated_export" | "manual_review";

export interface TaxRule {
  /** Stable id recorded on each order line as the audit trail ("rule:<id>"). */
  id: string;
  /** ISO 3166-1 alpha-2 customer country the rule applies to. */
  country: string;
  taxClass: Exclude<TaxClass, "unknown">;
  /** Basis points: 2000 = 20.00%. */
  rateBps: number;
  /** Absent = "taxable". */
  treatment?: TaxTreatment;
  /** Required (true) for "zero_rated_export": a named person at the company has had the treatment confirmed by its tax adviser. */
  adviserConfirmed?: boolean;
}

export const TAX_TREATMENTS: readonly TaxTreatment[] = ["taxable", "zero_rated_export", "manual_review"];

/** True when a customer from this rule's country may be sold to online. */
export const isSellable = (r: TaxRule): boolean => r.treatment !== "manual_review";

export interface TaxConfig {
  rules: readonly TaxRule[];
}

export const NO_TAX_RULES: TaxConfig = Object.freeze({ rules: Object.freeze([]) as readonly TaxRule[] });

export type TaxResult =
  | { status: "calculated"; ruleId: string; rateBps: number; netCents: number; taxCents: number; grossCents: number }
  | { status: "unconfigured" }
  | { status: "unknown_country" }
  | { status: "unknown_tax_class" }
  | { status: "no_rule" }
  | { status: "manual_review" };

export interface TaxInput {
  config: TaxConfig;
  /** Customer (billing) country. Null/blank = not known yet. */
  country: string | null;
  taxClass: TaxClass;
  /** The line amount as stored. */
  amountCents: number;
  /** True when `amountCents` already includes tax. */
  amountIncludesTax: boolean;
}

export function calculateTax(i: TaxInput): TaxResult {
  assertCents(i.amountCents, "amountCents");
  if (i.config.rules.length === 0) return { status: "unconfigured" };
  if (!i.country || !/^[A-Z]{2}$/.test(i.country)) return { status: "unknown_country" };
  if (i.taxClass === "unknown") return { status: "unknown_tax_class" };
  const rule = i.config.rules.find((r) => r.country === i.country && r.taxClass === i.taxClass);
  if (!rule) return { status: "no_rule" };
  if (rule.treatment === "manual_review") return { status: "manual_review" };
  if (i.amountIncludesTax) {
    const net = Math.floor((i.amountCents * 10_000 + (10_000 + rule.rateBps) / 2) / (10_000 + rule.rateBps));
    return { status: "calculated", ruleId: rule.id, rateBps: rule.rateBps, netCents: net, taxCents: i.amountCents - net, grossCents: i.amountCents };
  }
  const tax = percentOf(i.amountCents, rule.rateBps);
  return { status: "calculated", ruleId: rule.id, rateBps: rule.rateBps, netCents: i.amountCents, taxCents: tax, grossCents: i.amountCents + tax };
}

/** Parses TAX_RULES_JSON. Throws on anything malformed: a bad tax configuration must stop commerce, not be tolerated. */
export function parseTaxConfig(json: string | null): TaxConfig {
  if (!json) return NO_TAX_RULES;
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error("TAX_RULES_JSON is not valid JSON");
  }
  if (!Array.isArray(data)) throw new Error("TAX_RULES_JSON must be an array of rules");
  const seen = new Set<string>();
  const rules = data.map((r, i): TaxRule => {
    const rule = r as Partial<TaxRule>;
    if (typeof rule.id !== "string" || !rule.id) throw new Error(`tax rule ${i}: id is required`);
    if (typeof rule.country !== "string" || !/^[A-Z]{2}$/.test(rule.country)) throw new Error(`tax rule ${rule.id}: country must be an ISO alpha-2 code`);
    if (!rule.taxClass || !["standard", "reduced", "zero", "exempt"].includes(rule.taxClass)) throw new Error(`tax rule ${rule.id}: taxClass is invalid`);
    if (rule.treatment === "manual_review" && rule.rateBps === undefined) rule.rateBps = 0;
    if (typeof rule.rateBps !== "number" || !Number.isInteger(rule.rateBps) || rule.rateBps < 0 || rule.rateBps > 10_000) throw new Error(`tax rule ${rule.id}: rateBps must be an integer from 0 to 10000`);
    const treatment = rule.treatment ?? "taxable";
    if (!(TAX_TREATMENTS as readonly string[]).includes(treatment)) throw new Error(`tax rule ${rule.id}: treatment is invalid`);
    if (treatment === "zero_rated_export" && (rule.rateBps !== 0 || rule.adviserConfirmed !== true)) throw new Error(`tax rule ${rule.id}: a zero_rated_export rule needs rateBps 0 and adviserConfirmed true (the tax adviser must confirm it first)`);
    const key = `${rule.country}/${rule.taxClass}`;
    if (seen.has(key)) throw new Error(`tax rule ${rule.id}: duplicate rule for ${key}`);
    seen.add(key);
    return { id: rule.id, country: rule.country, taxClass: rule.taxClass, rateBps: rule.rateBps, ...(treatment !== "taxable" ? { treatment } : {}), ...(treatment === "zero_rated_export" ? { adviserConfirmed: true } : {}) };
  });
  return { rules };
}

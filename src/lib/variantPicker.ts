// Builds the variant picker from the members of a product family. Pure and data-driven: a dimension
// (licence type, duration, devices, users, region, platform) appears only if the family's members
// actually differ on it, so nothing is hard-coded to one product kind. Each option points at a real
// purchasable variant (its own id and URL); choosing one never edits the product being viewed.

import { comparePrice, describeTerm, licenceTypeLabel, regionLabel } from "@/lib/format";
import type { VariantSummary } from "@/types/catalogue";

export type DimensionKey = "licenceType" | "term" | "devices" | "users" | "region" | "platform";

export interface PickerOption {
  /** Display text of this value. */
  label: string;
  /** The variant a click on this option goes to. */
  target: VariantSummary;
  selected: boolean;
}

export interface PickerGroup {
  key: DimensionKey | "variant";
  label: string;
  options: PickerOption[];
}

interface Dimension {
  key: DimensionKey;
  label: string;
  /** Stable identity of the value, so equal values compare equal. */
  id(v: VariantSummary): string;
  text(v: VariantSummary): string;
  /** Sort position among the values of this dimension; unknown last. */
  order(v: VariantSummary): number;
}

const UNKNOWN = "Not specified";
const count = (n: number | "unlimited" | null) => (n === null ? Number.POSITIVE_INFINITY : n === "unlimited" ? Number.MAX_SAFE_INTEGER : n);

const DIMENSIONS: Dimension[] = [
  { key: "licenceType", label: "Licence type", id: (v) => v.licenceType ?? "?", text: (v) => (v.licenceType ? licenceTypeLabel(v.licenceType) : UNKNOWN), order: () => 0 },
  {
    key: "term",
    label: "Duration",
    id: (v) => (v.termMonths === null ? `none:${v.licenceType ?? "?"}` : String(v.termMonths)),
    text: (v) => (v.termMonths === null && v.licenceType === null ? UNKNOWN : describeTerm(v.termMonths, v.licenceType)),
    order: (v) => v.termMonths ?? Number.MAX_SAFE_INTEGER,
  },
  {
    key: "devices",
    label: "Devices",
    id: (v) => String(v.devices),
    text: (v) => (v.devices === null ? UNKNOWN : v.devices === "unlimited" ? "Unlimited" : `${v.devices} ${v.devices === 1 ? "device" : "devices"}`),
    order: (v) => count(v.devices),
  },
  {
    key: "users",
    label: "Users",
    id: (v) => String(v.users),
    text: (v) => (v.users === null ? UNKNOWN : `${v.users} ${v.users === 1 ? "user" : "users"}`),
    order: (v) => count(v.users),
  },
  { key: "region", label: "Region", id: (v) => v.region ?? "?", text: (v) => (v.region ? regionLabel(v.region) : UNKNOWN), order: () => 0 },
  { key: "platform", label: "Platform", id: (v) => [...v.platforms].sort().join("|"), text: (v) => (v.platforms.length ? v.platforms.join(", ") : UNKNOWN), order: () => 0 },
];

const cheapest = (a: VariantSummary, b: VariantSummary) => comparePrice(a.priceCents, b.priceCents) || a.name.localeCompare(b.name);

/**
 * `current` must be one of `all`. Returns no groups when the family has a single member.
 * When members differ only by their own label (or not visibly at all) a single "Option" group lists them.
 */
export function buildPicker(current: VariantSummary, all: readonly VariantSummary[]): PickerGroup[] {
  const members = all.some((v) => v.id === current.id) ? [...all] : [current, ...all];
  if (members.length < 2) return [];

  const varying = DIMENSIONS.filter((d) => new Set(members.map(d.id)).size > 1);
  if (varying.length === 0) {
    return [
      {
        key: "variant",
        label: "Option",
        options: [...members].sort(cheapest).map((v) => ({ label: v.variantLabel ?? v.sku ?? v.name, target: v, selected: v.id === current.id })),
      },
    ];
  }

  return varying.map((d) => {
    const values = new Map<string, VariantSummary[]>();
    for (const v of members) values.set(d.id(v), [...(values.get(d.id(v)) ?? []), v]);
    const options = [...values.values()]
      .map((group): PickerOption => {
        // Keep as many of the other chosen values as possible; fall back to the cheapest.
        const others = varying.filter((o) => o.key !== d.key);
        const score = (v: VariantSummary) => others.filter((o) => o.id(v) === o.id(current)).length;
        const target = [...group].sort((a, b) => Number(b.id === current.id) - Number(a.id === current.id) || score(b) - score(a) || cheapest(a, b))[0];
        return { label: d.text(group[0]), target, selected: d.id(group[0]) === d.id(current) };
      })
      .sort((a, b) => d.order(a.target) - d.order(b.target) || a.label.localeCompare(b.label));
    return { key: d.key, label: d.label, options };
  });
}

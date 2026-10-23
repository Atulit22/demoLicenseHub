// Pure display helpers with no data-source dependency, so client components can use them
// without bundling the catalogue data. Re-exported from lib/catalogue.ts for existing imports.

import type { LicenceType, Sort } from "@/types/catalogue";

export const LICENCE_TYPE_LABEL: Record<LicenceType, string> = {
  subscription: "Subscription",
  perpetual: "Perpetual licence",
  "second-hand": "Second-hand licence",
};

export const SORT_LABEL: Record<Sort, string> = {
  featured: "Featured",
  "name-asc": "Name A–Z",
  "brand-asc": "Publisher A–Z",
  "price-asc": "Price: low to high",
  "price-desc": "Price: high to low",
};

export function formatPrice(priceCents: number): string {
  return new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR" }).format(priceCents / 100);
}

export function describeTerm(termMonths: number | null): string {
  if (termMonths === null) return "No expiry";
  if (termMonths % 12 === 0) return termMonths === 12 ? "1 year" : `${termMonths / 12} years`;
  return `${termMonths} months`;
}

export function describeUsage(devices: number | "unlimited", users: number): string {
  const d = devices === "unlimited" ? "Unlimited devices" : `${devices} ${devices === 1 ? "device" : "devices"}`;
  return `${d} · ${users} ${users === 1 ? "user" : "users"}`;
}

export type StockLevel = "in-stock" | "low" | "out";
export const LOW_STOCK_THRESHOLD = 3;
export function stockLevel(stock: number): StockLevel {
  return stock <= 0 ? "out" : stock <= LOW_STOCK_THRESHOLD ? "low" : "in-stock";
}

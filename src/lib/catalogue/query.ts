// URL contract: /products?q=&publisher=&category=&subcategory=&platform=&edition=&architecture=&availability=&region=&type=&sort=&page=
// Pure and synchronous: it only reads the syntax. Whether a publisher or category exists is decided
// by the repository, which drops unknown ones.

import { AVAILABILITY_FILTERS, LICENCE_TYPES, REGIONS, SORTS, type AvailabilityFilter, type CatalogueQuery, type LicenceType, type Region, type Sort } from "@/types/catalogue";

type RawParams = Record<string, string | string[] | undefined>;

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;
const oneOf = <T extends string>(allowed: readonly T[], v: string | undefined) => allowed.find((a) => a.toLowerCase() === v?.toLowerCase());

/** A positive whole number, or 1. Anything else ("0", "-2", "abc", "1.5") is page 1. */
export function parsePage(v: string | undefined): number {
  return v && /^\d{1,6}$/.test(v) && Number(v) >= 1 ? Number(v) : 1;
}

export function parseQuery(params: RawParams): CatalogueQuery {
  return {
    q: first(params.q)?.slice(0, 80),
    publisher: first(params.publisher)?.toLowerCase(),
    category: first(params.category)?.toLowerCase(),
    subcategory: first(params.subcategory)?.toLowerCase(),
    platform: first(params.platform)?.slice(0, 40),
    edition: first(params.edition)?.slice(0, 40),
    architecture: first(params.architecture)?.slice(0, 40),
    availability: oneOf<AvailabilityFilter>(AVAILABILITY_FILTERS, first(params.availability)),
    region: oneOf<Region>(REGIONS, first(params.region)),
    type: oneOf<LicenceType>(LICENCE_TYPES, first(params.type)),
    sort: oneOf<Sort>(SORTS, first(params.sort)) ?? "featured",
    page: parsePage(first(params.page)),
  };
}

/** The URL for a query, leaving out defaults so shared links stay short. Used by the pagination links. */
export function queryToSearch(q: CatalogueQuery, overrides: Partial<CatalogueQuery> = {}): string {
  const m = { ...q, ...overrides };
  const p = new URLSearchParams();
  if (m.q) p.set("q", m.q);
  if (m.publisher) p.set("publisher", m.publisher);
  if (m.category) p.set("category", m.category);
  if (m.subcategory) p.set("subcategory", m.subcategory);
  if (m.platform) p.set("platform", m.platform);
  if (m.edition) p.set("edition", m.edition);
  if (m.architecture) p.set("architecture", m.architecture);
  if (m.availability) p.set("availability", m.availability);
  if (m.region) p.set("region", m.region);
  if (m.type) p.set("type", m.type);
  if (m.sort !== "featured") p.set("sort", m.sort);
  if (m.page > 1) p.set("page", String(m.page));
  const s = p.toString();
  return s ? `?${s}` : "";
}

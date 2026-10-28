// Page, sort and filter parameters for admin lists. Every list is paged by the server: a request can never ask for
// "everything", and unknown filter values are dropped rather than passed on to a query.

export type SearchInput = Record<string, string | string[] | undefined>;

export const DEFAULT_PAGE_SIZE = 25;
export const MAX_PAGE_SIZE = 100;

export interface PageRequest {
  page: number;
  pageSize: number;
}

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
}

/** First value of a (possibly repeated) parameter, trimmed; undefined when absent or blank. */
export function one(input: SearchInput, key: string): string | undefined {
  const v = input[key];
  const s = (Array.isArray(v) ? v[0] : v)?.trim();
  return s ? s : undefined;
}

/** The value if it is one of `allowed`, else undefined. */
export function oneOf<T extends string>(input: SearchInput, key: string, allowed: readonly T[]): T | undefined {
  const v = one(input, key);
  return v !== undefined && (allowed as readonly string[]).includes(v) ? (v as T) : undefined;
}

/** Free-text search, bounded so a pathological query cannot reach the database. */
export const searchText = (input: SearchInput, key = "q"): string | undefined => one(input, key)?.slice(0, 100);

/** An opaque record id as the database stores it (cuid or similar); anything else is ignored. */
export function idParam(input: SearchInput, key: string): string | undefined {
  const v = one(input, key);
  return v !== undefined && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/.test(v) ? v : undefined;
}

export function parsePage(input: SearchInput): PageRequest {
  const page = Number(one(input, "page") ?? 1);
  const size = Number(one(input, "pageSize") ?? DEFAULT_PAGE_SIZE);
  return {
    page: Number.isSafeInteger(page) && page >= 1 && page <= 100_000 ? page : 1,
    pageSize: Number.isSafeInteger(size) && size >= 1 ? Math.min(size, MAX_PAGE_SIZE) : DEFAULT_PAGE_SIZE,
  };
}

export const skipTake = (r: PageRequest) => ({ skip: (r.page - 1) * r.pageSize, take: r.pageSize });

export function paged<T>(items: T[], total: number, r: PageRequest): Paged<T> {
  return { items, total, page: r.page, pageSize: r.pageSize, pageCount: Math.max(1, Math.ceil(total / r.pageSize)) };
}

export type SortDir = "asc" | "desc";
export const sortDir = (input: SearchInput, fallback: SortDir): SortDir => oneOf(input, "dir", ["asc", "desc"] as const) ?? fallback;

/** A date filter ("2030-01-31") as the start of that day in UTC; undefined for anything else. */
export function dateParam(input: SearchInput, key: string, endOfDay = false): Date | undefined {
  const v = one(input, key);
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return undefined;
  const d = new Date(`${v}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}Z`);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

// Pure pagination. The /products page is bounded by PAGE_SIZE; the page number lives in the URL.

/** 24 divides evenly into the 2-, 3- and 4-column grids, so no page ends in a ragged row. */
export const PAGE_SIZE = 24;

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
}

/** `page` is 1-based and is clamped into the real range, so out-of-range URLs show the nearest page. */
export function paginate<T>(items: readonly T[], page: number, pageSize: number = PAGE_SIZE): Paged<T> {
  const size = Math.max(1, Math.floor(pageSize));
  const pageCount = Math.max(1, Math.ceil(items.length / size));
  const current = Number.isFinite(page) ? Math.min(Math.max(1, Math.floor(page)), pageCount) : 1;
  return { items: items.slice((current - 1) * size, current * size), total: items.length, page: current, pageSize: size, pageCount };
}

/** Page numbers to link to: first, last, and a window around the current page, with `null` for a gap. */
export function pageWindow(page: number, pageCount: number, radius = 1): (number | null)[] {
  const wanted = new Set([1, pageCount]);
  for (let p = page - radius; p <= page + radius; p++) if (p >= 1 && p <= pageCount) wanted.add(p);
  const sorted = [...wanted].sort((a, b) => a - b);
  const out: (number | null)[] = [];
  sorted.forEach((p, i) => {
    if (i > 0 && p - sorted[i - 1] > 1) out.push(null);
    out.push(p);
  });
  return out;
}

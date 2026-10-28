import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { pageWindow } from "@/lib/catalogue/pagination";
import { queryToSearch } from "@/lib/catalogue/query";
import { cx } from "@/lib/cx";
import type { CatalogueQuery } from "@/types/catalogue";

const item =
  "grid h-10 min-w-10 place-items-center rounded-store-sm border px-3 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

/**
 * URL-driven pagination: every control is a plain link carrying the current filters, search and sort,
 * so pages are shareable, crawlable and work with Back / Forward and without JavaScript.
 */
export function Pagination({ query, page, pageCount, basePath = "/products" }: { query: CatalogueQuery; page: number; pageCount: number; basePath?: string }) {
  if (pageCount <= 1) return null;
  const href = (p: number) => `${basePath}${queryToSearch({ sort: "featured", page: 1, ...(basePath === "/products" ? query : {}) }, { page: p })}`;
  return (
    <nav aria-label="Pagination" className="flex flex-wrap items-center justify-center gap-2 pt-2">
      {page > 1 ? (
        <Link href={href(page - 1)} rel="prev" className={cx(item, "gap-1 border-line-strong bg-surface text-fg hover:bg-surface-muted")}>
          <ChevronLeft className="size-4" aria-hidden /> Previous
        </Link>
      ) : null}
      {pageWindow(page, pageCount).map((p, i) =>
        p === null ? (
          <span key={`gap-${i}`} className="px-1 text-fg-subtle" aria-hidden>
            …
          </span>
        ) : (
          <Link
            key={p}
            href={href(p)}
            aria-label={`Page ${p}`}
            aria-current={p === page ? "page" : undefined}
            className={cx(item, p === page ? "border-primary bg-primary font-semibold text-white" : "border-line-strong bg-surface text-fg hover:bg-surface-muted")}
          >
            {p}
          </Link>
        ),
      )}
      {page < pageCount ? (
        <Link href={href(page + 1)} rel="next" className={cx(item, "gap-1 border-line-strong bg-surface text-fg hover:bg-surface-muted")}>
          Next <ChevronRight className="size-4" aria-hidden />
        </Link>
      ) : null}
    </nav>
  );
}

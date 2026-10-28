import Link from "next/link";
import { cx } from "@/lib/cx";
import { buildPicker } from "@/lib/variantPicker";
import type { VariantSummary } from "@/types/catalogue";

/**
 * Option groups for a product family (see lib/variantPicker.ts). Every option is a plain link to a real
 * variant's own page, so the selection is a normal URL: it can be shared, bookmarked, and used with
 * Back / Forward, and the basket button on that page always carries that variant's own id.
 * It renders nothing for a product that has no sibling variants.
 */
export function VariantPicker({ current, family }: { current: VariantSummary; family: VariantSummary[] }) {
  const groups = buildPicker(current, family);
  if (groups.length === 0) return null;
  return (
    <div className="space-y-4" role="group" aria-label="Choose an option">
      {groups.map((g) => (
        <div key={g.key}>
          <p className="mb-1.5 text-xs font-medium text-fg-muted" id={`opt-${g.key}`}>
            {g.label}
          </p>
          <ul className="flex flex-wrap gap-2" aria-labelledby={`opt-${g.key}`}>
            {g.options.map((o) => (
              <li key={o.label}>
                <Link
                  href={`/products/${o.target.slug}`}
                  replace
                  scroll={false}
                  aria-current={o.selected ? "true" : undefined}
                  className={cx(
                    "inline-flex min-h-10 items-center rounded-store-sm border px-3.5 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
                    o.selected ? "border-primary bg-info-soft font-semibold text-fg" : "border-line-strong bg-surface text-fg hover:border-fg-subtle hover:bg-surface-muted",
                  )}
                >
                  {o.label}
                  {o.selected && <span className="sr-only"> (selected)</span>}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { cx } from "@/lib/cx";
import type { DirectoryEntry } from "@/types/catalogue";
import { CategoryIcon } from "./CategoryIcon";
import { ProductVisual } from "./ProductVisual";

/**
 * Category tile. The accent colour comes from data-cat (see globals.css).
 * `wide` tiles show the category's product artwork; compact tiles show an icon, which gives the grid variety.
 */
export function CategoryItem({ entry, wide = false }: { entry: DirectoryEntry; wide?: boolean }) {
  return (
    <Link
      href={`/products?category=${entry.slug}`}
      data-cat={entry.slug}
      className="group/card relative flex h-full overflow-hidden rounded-store border border-line bg-surface transition-[border-color,box-shadow] duration-200 hover:border-accent hover:shadow-raised"
    >
      <span className={cx("flex min-w-0 flex-1 flex-col gap-4 p-5", wide && "sm:max-w-[58%]")}>
        <span className="grid size-11 place-items-center rounded-store-sm bg-accent-soft text-accent transition-colors duration-200 group-hover/card:bg-accent group-hover/card:text-white">
          <CategoryIcon slug={entry.slug} className="size-5" />
        </span>
        <span className="flex-1">
          <span className="block text-base font-semibold tracking-tight">{entry.name}</span>
          <span className="mt-1 block text-sm text-fg-muted">{entry.description}</span>
        </span>
        <span className="flex items-center justify-between gap-3 text-sm">
          <span className="font-mono text-xs text-fg-muted">
            {entry.productCount} {entry.productCount === 1 ? "product" : "products"}
          </span>
          <ArrowRight className="size-4 text-fg-subtle transition-all duration-200 group-hover/card:translate-x-1 group-hover/card:text-accent motion-reduce:transform-none" aria-hidden />
        </span>
      </span>
      {wide && <ProductVisual category={entry.slug} className="hidden w-[42%] shrink-0 border-l border-line sm:block" />}
    </Link>
  );
}

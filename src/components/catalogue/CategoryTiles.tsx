import Link from "next/link";
import type { DirectoryEntry } from "@/types/catalogue";
import { CategoryIcon } from "./CategoryIcon";

/** Compact category tiles: icon, name and product count. The accent colour comes from data-cat (see globals.css). */
export function CategoryTiles({ entries }: { entries: DirectoryEntry[] }) {
  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      {entries.map((c) => (
        <li key={c.slug}>
          <Link
            href={`/products?category=${c.slug}`}
            data-cat={c.slug}
            className="group/tile flex h-full items-center gap-3 rounded-store border border-line bg-surface p-3 transition-[border-color,box-shadow] duration-200 hover:border-accent hover:shadow-raised"
          >
            <span className="grid size-10 shrink-0 place-items-center rounded-store-sm bg-accent-soft text-accent transition-colors duration-200 group-hover/tile:bg-accent group-hover/tile:text-white">
              <CategoryIcon slug={c.slug} className="size-5" />
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-semibold leading-snug">{c.name}</span>
              <span className="block text-xs text-fg-muted">
                {c.productCount} {c.productCount === 1 ? "product" : "products"}
              </span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

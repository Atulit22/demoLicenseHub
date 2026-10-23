import Link from "next/link";
import type { DirectoryEntry } from "@/types/catalogue";

/** Quick catalogue filters as plain links; they land on /products with the filter in the URL. */
export function CategoryPills({ categories }: { categories: DirectoryEntry[] }) {
  const pill =
    "inline-flex h-9 items-center whitespace-nowrap rounded-store-sm border px-3.5 text-sm font-medium transition-colors duration-150";
  return (
    <nav aria-label="Browse the catalogue" className="-mx-4 mb-6 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      <ul className="flex gap-2 sm:flex-wrap">
        <li>
          <Link href="/products" className={`${pill} border-fg bg-fg text-bg hover:bg-fg/90`}>
            All software
          </Link>
        </li>
        {categories.map((c) => (
          <li key={c.slug}>
            <Link
              href={`/products?category=${c.slug}`}
              data-cat={c.slug}
              className={`${pill} border-line-strong bg-surface text-fg-muted hover:border-accent hover:bg-accent-soft hover:text-fg`}
            >
              <span className="mr-2 size-2 rounded-full bg-accent" aria-hidden />
              {c.name}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

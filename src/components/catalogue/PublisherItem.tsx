import Link from "next/link";
import { ChevronRight } from "lucide-react";
import type { PublisherEntry } from "@/types/catalogue";
import { PublisherWordmark } from "./PublisherWordmark";

/** Row in the publishers directory. */
export function PublisherItem({ entry }: { entry: PublisherEntry }) {
  return (
    <Link href={`/products?publisher=${entry.slug}`} className="group flex items-center gap-4 p-4 transition-colors hover:bg-surface-muted">
      <span className="min-w-0 flex-1">
        <PublisherWordmark name={entry.name} className="block text-lg" />
        <span className="block truncate text-sm text-fg-muted">{entry.description}</span>
        <span className="mt-0.5 block truncate text-xs text-fg-subtle">{entry.categories.join(" · ")}</span>
      </span>
      <span className="shrink-0 text-sm tabular-nums text-fg-muted">{entry.productCount}</span>
      <ChevronRight className="size-4 shrink-0 text-fg-subtle" aria-hidden />
    </Link>
  );
}

/** Compact tile for the home page. */
export function PublisherTile({ entry }: { entry: PublisherEntry }) {
  return (
    <Link href={`/products?publisher=${entry.slug}`} className="group flex h-full flex-col justify-between gap-6 bg-surface p-5 transition-colors hover:bg-surface-muted">
      <PublisherWordmark name={entry.name} className="text-xl" />
      <span className="flex items-center justify-between text-sm text-fg-muted">
        <span className="tabular-nums">
          {entry.productCount} {entry.productCount === 1 ? "product" : "products"}
        </span>
        <ChevronRight className="size-4 text-fg-subtle transition-transform group-hover:translate-x-0.5" aria-hidden />
      </span>
    </Link>
  );
}

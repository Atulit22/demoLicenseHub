import Link from "next/link";
import { ArrowRight } from "lucide-react";
import type { PublisherEntry } from "@/types/catalogue";
import { PublisherWordmark } from "./PublisherWordmark";

/**
 * Editorial publisher directory: a short intro on the left, large typographic wordmarks on the right.
 * Wordmarks are plain type, not logos. Real publisher logos may only be added when client-supplied
 * or licensed (see docs/external-assets.md).
 */
export function PublisherEditorial({ entries }: { entries: PublisherEntry[] }) {
  return (
    <div className="grid gap-10 lg:grid-cols-[18rem_1fr] lg:gap-14">
      <div>
        <p className="font-mono text-xs tracking-[0.08em] text-fg-subtle">PUBLISHERS · SAMPLE DATA</p>
        <h2 className="mt-3 text-2xl font-semibold leading-tight tracking-tight sm:text-3xl">Browse by publisher</h2>
        <p className="mt-3 text-sm text-fg-muted">
          Eight fictional publishers populate this demo catalogue. None of them represents a real company or commercial relationship.
        </p>
        <Link href="/publishers" className="mt-5 inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline">
          All publishers <ArrowRight className="size-4" aria-hidden />
        </Link>
      </div>

      <ul className="grid border-t border-line-strong sm:grid-cols-2 sm:gap-x-10">
        {entries.map((p) => (
          <li key={p.slug} className="border-b border-line">
            <Link href={`/products?publisher=${p.slug}`} className="group/pub flex items-baseline justify-between gap-4 py-4">
              <span className="min-w-0">
                <PublisherWordmark name={p.name} className="block text-2xl transition-transform duration-200 group-hover/pub:translate-x-1 motion-reduce:transform-none" />
                <span className="mt-0.5 block truncate text-xs text-fg-muted">{p.categories.join(" · ")}</span>
              </span>
              <span className="flex shrink-0 items-center gap-2 font-mono text-xs text-fg-muted">
                {p.productCount}
                <ArrowRight className="size-4 text-fg-subtle transition-all duration-200 group-hover/pub:translate-x-1 group-hover/pub:text-primary" aria-hidden />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

"use client";

import Link from "next/link";
import { ArrowRight, ChevronLeft, ChevronRight } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { cx } from "@/lib/cx";
import type { PublisherEntry } from "@/types/catalogue";

const ARROW = "inline-flex size-10 items-center justify-center rounded-full bg-white/[0.06] text-white ring-1 ring-inset ring-white/10 transition-colors hover:bg-white/[0.12] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-white/[0.06]";
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * "Shop by publisher": a dark band under the home shelf with one tile per publisher that has products, in the
 * catalogue's own publisher order. Each tile opens the existing publisher filter (/products?publisher=slug), so there is
 * no second filtering system. Nothing is listed by hand: a publisher added in the admin appears once it has a product.
 * Tiles show the publisher's name as plain type; a logo is used only once one is supplied or licensed (see
 * docs/external-assets.md). Tiles keep a fixed width, so the row is centred when it fits and scrolls (swipe, trackpad,
 * arrows) when it does not. The row is its own overflow box and never widens the page.
 */
export function BrandStrip({ publishers, logos = {} }: { publishers: PublisherEntry[]; logos?: Record<string, string> }) {
  const shown = publishers.filter((p) => p.productCount > 0);
  const scroller = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: true, end: true });

  const measure = useCallback(() => {
    const el = scroller.current;
    if (el) setEdges({ start: el.scrollLeft <= 1, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 1 });
  }, []);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure, shown.length]);

  if (shown.length === 0) return null;

  const page = (dir: 1 | -1) => {
    const el = scroller.current;
    if (el) el.scrollBy({ left: dir * el.clientWidth * 0.8, behavior: reducedMotion() ? "auto" : "smooth" });
  };

  return (
    <section aria-labelledby="brand-strip-title" className="bg-dark py-12 sm:py-16">
      <div className="store-container">
        <div className="mb-8 flex items-end justify-between gap-6">
          <div>
            <p className="flex items-center gap-2 font-mono text-xs tracking-[0.08em] text-on-dark-muted">
              <span className="h-px w-6 bg-action" aria-hidden />
              PUBLISHERS
            </p>
            <h2 id="brand-strip-title" className="mt-3 font-serif text-2xl font-medium tracking-tight text-white sm:text-[2rem] sm:leading-tight">Shop by publisher</h2>
            <p className="mt-1.5 max-w-xl text-sm text-on-dark-muted">Trusted software from leading publishers.</p>
          </div>
          {!(edges.start && edges.end) && (
            <div className="hidden shrink-0 gap-2 sm:flex">
              <button type="button" onClick={() => page(-1)} disabled={edges.start} aria-label="Previous publishers" className={ARROW}>
                <ChevronLeft className="size-5" aria-hidden />
              </button>
              <button type="button" onClick={() => page(1)} disabled={edges.end} aria-label="Next publishers" className={ARROW}>
                <ChevronRight className="size-5" aria-hidden />
              </button>
            </div>
          )}
        </div>

        <nav aria-label="Browse by publisher">
          <div ref={scroller} onScroll={measure} className="mx-auto w-fit max-w-full overflow-x-auto overscroll-x-contain py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <ul className="flex snap-x snap-mandatory gap-3 sm:gap-4">
              {shown.map((p) => (
                <li key={p.slug} className="shrink-0 snap-start">
                  <Link
                    href={`/products?publisher=${encodeURIComponent(p.slug)}`}
                    className={cx(
                      "group/tile relative flex h-32 w-40 flex-col items-center justify-center overflow-hidden rounded-md bg-white/[0.04] px-4 ring-1 ring-inset ring-white/[0.07] sm:h-36 sm:w-52",
                      "transition-[background-color,box-shadow,transform] duration-200 hover:-translate-y-0.5 hover:bg-white/[0.07] hover:ring-action/50 hover:shadow-[0_10px_24px_-14px_rgb(0_0_0/0.8)]",
                      "focus-visible:-translate-y-0.5 focus-visible:bg-white/[0.07] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white motion-reduce:transform-none",
                    )}
                  >
                    {/* Logo and name share one colour (the logo is a mask filled with currentColor) and sit on one centred line, logo on the left. */}
                    <span className="flex max-w-full items-center justify-center gap-2 text-white/85 transition-colors duration-200 group-hover/tile:text-white group-focus-visible/tile:text-white sm:gap-2.5">
                      {logos[p.slug] && (
                        <span
                          aria-hidden
                          className="block size-6 shrink-0 bg-current sm:size-7"
                          style={{ WebkitMask: `url(${logos[p.slug]}) center / contain no-repeat`, mask: `url(${logos[p.slug]}) center / contain no-repeat` }}
                        />
                      )}
                      <span className="min-w-0 truncate text-xl font-semibold leading-none tracking-tight sm:text-2xl">{p.name}</span>
                    </span>
                    {/* The caption slot is one line tall: the count crossfades to "View products" so nothing shifts. */}
                    <span className="relative mt-3 block h-5 w-full text-center text-xs">
                      <span className="absolute inset-0 text-on-dark-muted transition-opacity duration-200 group-hover/tile:opacity-0 group-focus-visible/tile:opacity-0">
                        {p.productCount} {p.productCount === 1 ? "product" : "products"}
                      </span>
                      <span className="absolute inset-0 inline-flex items-center justify-center gap-1 font-medium text-action opacity-0 transition-opacity duration-200 group-hover/tile:opacity-100 group-focus-visible/tile:opacity-100">
                        View products
                        <ArrowRight className="size-3.5 transition-transform duration-200 group-hover/tile:translate-x-0.5 motion-reduce:transform-none" aria-hidden />
                      </span>
                    </span>
                    <span className="absolute inset-x-0 bottom-0 h-0.5 origin-left scale-x-0 bg-action transition-transform duration-200 group-hover/tile:scale-x-100 group-focus-visible/tile:scale-x-100 motion-reduce:transition-none" aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </nav>
      </div>
    </section>
  );
}

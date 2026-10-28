"use client";

import Link from "next/link";
import { ArrowRight, ChevronLeft, ChevronRight, PackageSearch } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { cx } from "@/lib/cx";
import type { ProductView } from "@/types/catalogue";
import { CatalogueShelfCard } from "./CatalogueShelfCard";

export interface ShelfTab {
  id: string;
  label: string;
  href: string;
  products: ProductView[];
}

const HIDE_SCROLLBAR = "[scrollbar-width:none] [&::-webkit-scrollbar]:hidden";
const ARROW = "absolute top-20 z-10 hidden size-10 items-center justify-center rounded-full bg-dark text-white shadow-raised transition-colors hover:bg-dark-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:inline-flex";
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * The home page product shelf: a rounded category bar over a horizontally scrolling row of products.
 * The server passes in every tab's (bounded) products once, so switching tabs is instant and fetches nothing.
 * The bar is a WAI-ARIA tablist (arrow keys, Home/End); on narrow screens it scrolls sideways and keeps the active
 * tab in view. The product row scrolls natively with snap points; the arrows only page it. Both scrollers are
 * their own overflow boxes, so neither can widen the page.
 */
export function CatalogueShelf({ tabs }: { tabs: ShelfTab[] }) {
  const [activeId, setActiveId] = useState(tabs[0]?.id);
  const [edges, setEdges] = useState({ start: true, end: true });
  const scroller = useRef<HTMLDivElement>(null);
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());

  const tab = tabs.find((t) => t.id === activeId) ?? tabs[0];
  const tabId = tab?.id;

  const measure = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    setEdges({ start: el.scrollLeft <= 1, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 1 });
  }, []);

  useEffect(() => {
    const el = scroller.current;
    if (!el) {
      setEdges({ start: true, end: true });
      return;
    }
    el.scrollTo({ left: 0 });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [tabId, measure]);

  if (!tab) return null;

  const select = (id: string, focus = false) => {
    setActiveId(id);
    const button = tabRefs.current.get(id);
    button?.scrollIntoView({ inline: "center", block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" });
    if (focus) button?.focus();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const i = tabs.findIndex((t) => t.id === tab.id);
    const next = e.key === "ArrowRight" ? (i + 1) % tabs.length : e.key === "ArrowLeft" ? (i - 1 + tabs.length) % tabs.length : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    select(tabs[next].id, true);
  };

  const page = (dir: 1 | -1) => {
    const el = scroller.current;
    if (el) el.scrollBy({ left: dir * el.clientWidth * 0.9, behavior: reducedMotion() ? "auto" : "smooth" });
  };

  return (
    <div>
      <div className={cx("overflow-x-auto border-b border-line-strong", HIDE_SCROLLBAR)}>
        <div role="tablist" aria-label="Product categories" onKeyDown={onKeyDown} className="flex gap-1 sm:gap-2">
          {tabs.map((t) => {
            const active = t.id === tab.id;
            return (
              <button
                key={t.id}
                ref={(el) => {
                  if (el) tabRefs.current.set(t.id, el);
                  else tabRefs.current.delete(t.id);
                }}
                type="button"
                role="tab"
                id={`shelf-tab-${t.id}`}
                aria-selected={active}
                aria-controls="shelf-panel"
                tabIndex={active ? 0 : -1}
                onClick={() => select(t.id)}
                className={cx(
                  "relative h-12 shrink-0 whitespace-nowrap px-3.5 text-sm transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary sm:px-4",
                  active ? "font-semibold text-fg" : "font-medium text-fg-muted hover:text-fg",
                )}
              >
                {t.label}
                <span className={cx("header-gradient-bg absolute inset-x-3 -bottom-px h-[3px] origin-left transition-transform duration-200 motion-reduce:transition-none sm:inset-x-4", active ? "scale-x-100" : "scale-x-0")} aria-hidden />
              </button>
            );
          })}
        </div>
      </div>

      <div id="shelf-panel" role="tabpanel" aria-labelledby={`shelf-tab-${tab.id}`} className="relative mt-10">
        {tab.products.length === 0 ? (
          <div key={tab.id} className="shelf-in flex min-h-80 flex-col items-center justify-center gap-3 rounded-store border border-dashed border-line-strong px-6 py-10 text-center">
            <PackageSearch className="size-8 text-fg-subtle" aria-hidden />
            <p className="font-semibold">No products available in this category yet.</p>
            <p className="max-w-md text-sm text-fg-muted">New {tab.label.toLowerCase()} listings appear here as soon as they are added to the catalogue.</p>
            <Link href="/products" className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">
              Browse all software <ArrowRight className="size-4" aria-hidden />
            </Link>
          </div>
        ) : (
          <>
            {!(edges.start && edges.end) && (
              <>
                <button type="button" onClick={() => page(-1)} disabled={edges.start} aria-label="Previous products" className={cx(ARROW, "-left-3 disabled:invisible")}>
                  <ChevronLeft className="size-5" aria-hidden />
                </button>
                <button type="button" onClick={() => page(1)} disabled={edges.end} aria-label="Next products" className={cx(ARROW, "-right-3 disabled:invisible")}>
                  <ChevronRight className="size-5" aria-hidden />
                </button>
              </>
            )}
            <div
              ref={scroller}
              onScroll={measure}
              role="region"
              aria-roledescription="carousel"
              aria-label={`${tab.label} products`}
              tabIndex={0}
              className={cx("overflow-x-auto overscroll-x-contain pb-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary", HIDE_SCROLLBAR)}
            >
              {/* --cols is how many cards fit: 1.6 on phones (the next card peeks, so it reads as swipeable), 5 from xl. */}
              <ul key={tab.id} className="shelf-in flex snap-x snap-mandatory gap-5 [--cols:1.6] sm:[--cols:3.2] lg:[--cols:4] xl:[--cols:5]">
                {tab.products.map((p, i) => (
                  <li
                    key={p.id}
                    role="group"
                    aria-roledescription="slide"
                    aria-label={`${i + 1} of ${tab.products.length}`}
                    className="w-[calc((100%-(var(--cols)-1)*1.25rem)/var(--cols))] shrink-0 snap-start"
                  >
                    <CatalogueShelfCard product={p} />
                  </li>
                ))}
              </ul>
            </div>
          </>
        )}
      </div>
      <p role="status" className="sr-only">{`${tab.products.length} ${tab.label} products shown`}</p>

      {tab.products.length > 0 && (
        <p className="mt-4 text-center">
          <Link href={tab.href} className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">
            View all {tab.label} <ArrowRight className="size-4" aria-hidden />
          </Link>
        </p>
      )}
    </div>
  );
}

/** Same footprint as the shelf, shown while the catalogue streams in, so the page does not jump. */
export function CatalogueShelfSkeleton() {
  return (
    <div aria-hidden>
      <div className="h-12 w-full border-b border-line-strong" />
      <ul className="mt-8 flex gap-5 overflow-hidden [--cols:1.6] sm:[--cols:3.2] lg:[--cols:4] xl:[--cols:5]">
        {Array.from({ length: 5 }, (_, i) => (
          <li key={i} className="flex w-[calc((100%-(var(--cols)-1)*1.25rem)/var(--cols))] shrink-0 flex-col items-center">
            <div className="h-44 w-full animate-pulse rounded-store bg-surface-muted sm:h-48" />
            <div className="mt-4 h-[4.5rem] w-4/5 animate-pulse rounded-store-sm bg-surface-muted" />
            <div className="mt-2 h-6 w-1/2 animate-pulse rounded-store-sm bg-surface-muted" />
            <div className="mt-4 h-11 w-44 max-w-full animate-pulse rounded-full bg-surface-muted" />
          </li>
        ))}
      </ul>
    </div>
  );
}

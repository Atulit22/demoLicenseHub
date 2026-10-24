"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore, type FocusEvent, type ReactNode } from "react";
import type { ProductView } from "@/types/catalogue";
import { ProductCard } from "./ProductCard";

const GAP = 16; // px, same as the catalogue grid

/** Cards visible at once for a given viewport width: ~4 desktop, 3 and 2 tablet, one with a peek of the next on mobile. */
function visibleCards(width: number): number {
  if (width >= 1000) return 4;
  if (width >= 700) return 3;
  if (width >= 460) return 2;
  return 1.15;
}

const subscribeReducedMotion = (cb: () => void) => {
  const q = window.matchMedia("(prefers-reduced-motion: reduce)");
  q.addEventListener("change", cb);
  return () => q.removeEventListener("change", cb);
};
const prefersReducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Reusable, fully automatic product carousel. It only lays out and moves ProductCards; prices, wishlist,
 * compare and basket all live in the cards and their shared providers, so any dataset can be passed in
 * (deals, best sellers, a category, a publisher).
 *
 * The track drifts right → left at `speed` px/s forever and never pauses on hover. It loops seamlessly:
 * the list is rendered in enough copies that wrapping the offset by exactly one list-width shows the same
 * pixels. Clicks work normally because cards are ordinary elements moving under a transform. Only keyboard
 * focus holds the track still (so a focused control does not slide away); a mouse click does not.
 * Visitors who prefer reduced motion get a plain, scrollable, static row instead.
 */
export function ProductCarousel({
  products,
  label,
  title,
  viewAll,
  speed = 30,
  visible: visibleFor = visibleCards,
  renderItem,
  className,
}: {
  products: ProductView[];
  /** Accessible name of the carousel. */
  label: string;
  title?: string;
  viewAll?: { href: string; label: string };
  /** Drift speed in px per second. */
  speed?: number;
  /** Cards visible at once for a measured width (can be fractional to show a peek of the next one). */
  visible?: (width: number) => number;
  /** Replaces the default ProductCard, so other designs can reuse the same moving track. */
  renderItem?: (product: ProductView) => ReactNode;
  className?: string;
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLUListElement>(null);
  const [width, setWidth] = useState(1200); // measured by the ResizeObserver below
  const reduced = useSyncExternalStore(subscribeReducedMotion, prefersReducedMotion, () => false);

  const count = products.length;
  const visible = visibleFor(width);
  const cardWidth = (width - GAP * (Math.ceil(visible) - 1)) / visible;
  const step = cardWidth + GAP;
  const setWidthPx = count * step;
  // Enough copies that the viewport never runs past the end while the offset sits anywhere in one list-width.
  const copies = reduced || setWidthPx <= 0 ? 1 : Math.ceil((width + step) / setWidthPx) + 1;

  const offset = useRef(0);
  const keyboardFocus = useRef(false);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // The animation loop. The position lives in a ref and is written straight to the transform, so a frame never re-renders React.
  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    if (reduced || setWidthPx <= 0) {
      track.style.transform = "";
      return;
    }
    let frame = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(now - last, 64) / 1000;
      last = now;
      if (!keyboardFocus.current) offset.current = (offset.current + speed * dt) % setWidthPx;
      track.style.transform = `translate3d(${-offset.current}px,0,0)`;
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [setWidthPx, speed, reduced]);

  // Clones exist only for the loop: hide them from assistive tech and keep them out of the tab order.
  useEffect(() => {
    trackRef.current?.querySelectorAll<HTMLElement>("[data-clone] a, [data-clone] button").forEach((el) => {
      el.tabIndex = -1;
    });
  });

  const onFocusCapture = (e: FocusEvent<HTMLDivElement>) => {
    if (reduced || !(e.target as HTMLElement).matches(":focus-visible")) return; // a mouse click must not stop the motion
    keyboardFocus.current = true;
    const slide = (e.target as HTMLElement).closest<HTMLElement>("[data-slide]");
    if (!slide || setWidthPx <= 0) return;
    const left = Number(slide.dataset.slide) * step;
    const rel = (((left - offset.current) % setWidthPx) + setWidthPx) % setWidthPx;
    if (rel + cardWidth > width) offset.current = left % setWidthPx; // bring a card the browser focused off-screen into view
  };

  if (count === 0) return null;

  return (
    <section aria-roledescription="carousel" aria-label={label} className={className}>
      {(title || viewAll) && (
        <div className="mb-3 flex flex-wrap items-baseline gap-x-4 gap-y-0.5">
          {title && <h2 className="text-xl font-semibold tracking-tight">{title}</h2>}
          {viewAll && (
            <Link href={viewAll.href} className="text-sm font-medium text-primary hover:underline">
              {viewAll.label} →
            </Link>
          )}
        </div>
      )}

      <div
        ref={viewportRef}
        className={reduced ? "overflow-x-auto pb-2" : "overflow-hidden"}
        onFocusCapture={onFocusCapture}
        onBlurCapture={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) keyboardFocus.current = false;
        }}
        onScroll={(e) => {
          if (!reduced) e.currentTarget.scrollLeft = 0; // focus can scroll an overflow-hidden box; the transform is the only thing that moves
        }}
      >
        <ul ref={trackRef} className="flex will-change-transform" style={{ gap: GAP, width: reduced ? "max-content" : undefined }}>
          {Array.from({ length: copies }, (_, copy) =>
            products.map((p, i) => (
              <li
                key={`${copy}-${p.slug}`}
                data-slide={copy * count + i}
                {...(copy > 0 ? { "data-clone": "", "aria-hidden": true } : {})}
                className="shrink-0"
                style={{ width: cardWidth }}
              >
                {renderItem ? renderItem(p) : <ProductCard product={p} />}
              </li>
            )),
          )}
        </ul>
      </div>
    </section>
  );
}

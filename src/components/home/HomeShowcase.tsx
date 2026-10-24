"use client";

import { useState } from "react";
import { cx } from "@/lib/cx";
import type { ProductView } from "@/types/catalogue";
import { ShowcaseProductCard } from "./ShowcaseProductCard";

const FEATURED = "featured";

const MAX_SHOWN = 5;

/**
 * Which tiles show at which grid width (2 columns on a phone, 3 at sm, 4 at lg, 5 at xl), so every row
 * is full instead of leaving a lone tile on the last line. Only matters when more than four are listed.
 */
const TILE_VISIBILITY = ["", "", "", "max-sm:block sm:max-lg:hidden", "hidden xl:block"];

/**
 * Dark showcase: brand statement, category tabs and a stationary row of products.
 * Tabs filter the real catalogue by category in place (no navigation); "Featured" shows the products
 * flagged as featured. Nothing moves on its own.
 */
export function HomeShowcase({ products, categories }: { products: ProductView[]; categories: { slug: string; name: string }[] }) {
  const [active, setActive] = useState(FEATURED);

  const featured = products.filter((p) => p.featured);
  const tabs = [{ slug: FEATURED, name: "Featured" }, ...categories.filter((c) => products.some((p) => p.category.slug === c.slug))];
  const shown = active === FEATURED ? (featured.length > 0 ? featured : products) : products.filter((p) => p.category.slug === active);
  const activeName = tabs.find((t) => t.slug === active)?.name ?? "Featured";

  return (
    <section className="bg-dark text-white" aria-labelledby="showcase-title">
      <div className="store-container py-10 sm:py-12">
        <div className="text-center">
          <h2 id="showcase-title" className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Software, <span className="header-gradient-text">simplified.</span>
          </h2>
          <p className="mx-auto mt-2 max-w-xl text-sm text-on-dark-muted sm:text-base">Every licence states its type, term and region up front. Demo catalogue, sample prices.</p>
        </div>

        <div className="mt-6 flex justify-center">
          <div role="group" aria-label="Product categories" className="flex max-w-full gap-1 overflow-x-auto rounded-store-sm bg-dark-raised p-1">
            {tabs.map((t) => (
              <button
                key={t.slug}
                type="button"
                aria-pressed={t.slug === active}
                onClick={() => setActive(t.slug)}
                className={cx(
                  "h-9 shrink-0 whitespace-nowrap rounded-[0.25rem] px-3.5 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-tb-orange",
                  t.slug === active ? "bg-tb-orange text-on-action" : "text-on-dark-muted hover:bg-white/10 hover:text-white",
                )}
              >
                {t.name}
              </button>
            ))}
          </div>
        </div>

        <ul className="mt-8 grid grid-cols-2 gap-x-4 gap-y-10 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5" aria-label={`${activeName} products`}>
          {shown.slice(0, MAX_SHOWN).map((p, i) => (
            <li key={p.slug} className={cx(shown.length > 4 && TILE_VISIBILITY[i])}>
              <ShowcaseProductCard product={p} />
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

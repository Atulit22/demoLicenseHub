import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { ProductVisual } from "@/components/catalogue/ProductVisual";
import { discountPercent, formatPrice } from "@/lib/format";
import { site } from "@/lib/site";
import type { NavPromo } from "@/lib/navigation";

const frame =
  "group/promo flex h-full flex-col overflow-hidden rounded-store border border-line bg-surface transition-[border-color,box-shadow] duration-200 hover:border-line-strong hover:shadow-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
const arrow = "size-4 transition-transform duration-200 group-hover/promo:translate-x-1 motion-reduce:transform-none";

/**
 * Promotional tile of a mega menu: artwork, name, licence facts, price, previous price, saving and a CTA.
 * It only shows what the product record carries. Without a price it says so and offers "View product";
 * without a product (`promo` null) it is a neutral placeholder that points at the menu's View All page.
 */
export function MenuPromo({ promo, fallbackHref }: { promo: NavPromo | null; fallbackHref: string }) {
  if (!promo) {
    return (
      <Link href={fallbackHref} className={frame}>
        <p className="border-b border-line bg-surface-muted px-3 py-1.5 text-xs font-semibold text-fg-muted">Featured product</p>
        <span className="flex flex-1 flex-col justify-center gap-1 p-4">
          <span className="text-sm font-semibold">Featured product to be announced</span>
          <span className="text-xs text-fg-muted">No product in this section is in the catalogue yet.</span>
          <span className="mt-2 flex items-center gap-1 text-sm font-medium text-primary">
            Browse the catalogue <ArrowRight className={arrow} aria-hidden />
          </span>
        </span>
      </Link>
    );
  }
  const discount = discountPercent(promo.priceCents, promo.listPriceCents);
  return (
    <Link href={promo.href} className={frame}>
      <p className="border-b border-line bg-surface-muted px-3 py-1.5 text-xs font-semibold text-fg-muted">{promo.eyebrow}</p>
      <ProductVisual category={promo.category} image={promo.image} className="h-28 border-b border-line" />
      <span className="flex flex-1 flex-col gap-0.5 p-3">
        <span className="text-xs font-medium text-fg-muted">{promo.publisher}</span>
        <span className="text-base font-semibold leading-snug tracking-tight group-hover/promo:text-primary">{promo.title}</span>
        {promo.variant && <span className="text-xs text-fg-muted">{promo.variant}</span>}
        {promo.facts && <span className="text-xs text-fg-muted">{promo.facts}</span>}
        <span className="mt-auto pt-3">
          {promo.priceCents !== null ? (
            <span className="block whitespace-nowrap font-mono tabular-nums">
              <span className="text-lg font-semibold text-action-ink">{formatPrice(promo.priceCents)}</span> <span className="font-sans text-xs text-fg-subtle">{site.priceNote}</span>
              {discount > 0 && promo.listPriceCents && (
                <span className="mt-0.5 block text-xs">
                  <s className="text-fg-subtle">{formatPrice(promo.listPriceCents)}</s>{" "}
                  <span className="rounded-store-sm bg-action px-1.5 py-0.5 font-sans font-semibold text-on-action">Save {discount}%</span>
                </span>
              )}
            </span>
          ) : (
            <span className="block text-xs text-fg-muted">Listed for reference. Price not available yet.</span>
          )}
          <span className="mt-2 flex items-center gap-1 text-sm font-medium text-primary">
            {promo.priceCents !== null && promo.purchasable ? "Shop now" : "View product"} <ArrowRight className={arrow} aria-hidden />
          </span>
        </span>
      </span>
    </Link>
  );
}

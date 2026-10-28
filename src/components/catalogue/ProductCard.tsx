import Link from "next/link";
import { Check } from "lucide-react";
import { AVAILABILITY_TEXT, AVAILABILITY_TONE, cardFacts, discountPercent, effectiveAvailability, formatPrice } from "@/lib/format";
import { cx } from "@/lib/cx";
import { site } from "@/lib/site";
import type { ProductView } from "@/types/catalogue";
import { AddToBasketButton } from "@/components/basket/AddToBasketButton";
import { CompareButton } from "@/components/compare/CompareButton";
import { WishlistButton } from "@/components/wishlist/WishlistButton";
import { ProductVisual } from "./ProductVisual";

/**
 * Retail product tile. Priority: artwork, publisher, name, variant, licence/platform facts, price,
 * availability, primary action. Save and Compare are small icon controls over the artwork. Only facts
 * the catalogue states are shown: no reduction, badge or "from" price unless the data supports it. A card
 * that stands for a product family offers "Choose option" instead of a quick add, because the right
 * variant is chosen on its page. `feature` is a wider horizontal variant used once in a grid.
 */
export function ProductCard({ product, variant = "default" }: { product: ProductView; variant?: "default" | "feature" }) {
  const status = effectiveAvailability(product);
  const feature = variant === "feature";
  const listPrice = product.listPriceCents;
  const discount = discountPercent(product.priceCents, listPrice);
  const facts = cardFacts(product);
  const family = product.family;
  const price = family ? family.fromPriceCents : product.priceCents;
  const factLine = [...facts.primary, ...facts.secondary];
  return (
    <article
      className={cx(
        "group/card relative flex h-full overflow-hidden rounded-store border border-line bg-surface transition-[border-color,box-shadow] duration-200 hover:border-line-strong",
        feature ? "flex-col sm:flex-row" : "flex-col",
      )}
    >
      <div className={cx("relative shrink-0", feature ? "h-40 border-b border-line sm:h-auto sm:min-h-full sm:w-[42%] sm:border-b-0 sm:border-r" : "h-36 border-b border-line")}>
        <ProductVisual category={product.category.slug} image={product.image} className="h-full w-full" />
        {discount > 0 && <span className="absolute left-2 top-2 rounded-store-sm bg-action px-1.5 py-0.5 text-xs font-bold text-on-action">−{discount}%</span>}
        <div className="absolute right-2 top-2 flex flex-col gap-1">
          <WishlistButton variant="icon" productId={product.id} name={product.name} />
          <CompareButton variant="icon" productId={product.id} name={product.name} />
        </div>
      </div>

      <div className={cx("flex min-w-0 flex-1 flex-col gap-2", feature ? "p-5" : "p-4")}>
        <div>
          <p className="truncate font-mono text-[11px] uppercase tracking-[0.08em] text-fg-subtle">{product.publisher.name}</p>
          <h3 className={cx("mt-0.5 line-clamp-2 font-semibold leading-snug tracking-tight", feature ? "text-lg" : "text-[15px]")}>
            {/* The one link in the card. Its ::after stretches over the whole card, so the card is clickable. */}
            <Link
              href={`/products/${product.slug}`}
              className="transition-colors after:absolute after:inset-0 hover:text-primary focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-primary"
            >
              {product.name}
            </Link>
          </h3>
          {product.variantLabel && !family && <p className="mt-0.5 truncate text-xs text-fg-muted">{product.variantLabel}</p>}
          {feature && product.description && <p className="mt-2 line-clamp-3 text-sm text-fg-muted">{product.description}</p>}
          {feature && product.features && (
            <ul className="mt-3 space-y-1 text-sm text-fg-muted">
              {product.features.slice(0, 3).map((f) => (
                <li key={f} className="flex gap-2">
                  <Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
                  <span>{f}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {factLine.length > 0 && <p className="line-clamp-2 text-xs leading-relaxed text-fg-muted">{factLine.join(" · ")}</p>}

        <div className="mt-auto space-y-2 pt-1">
          <div className="flex items-end justify-between gap-2">
            <p className="whitespace-nowrap font-mono tabular-nums">
              {family && price !== null && <span className="mr-1 font-sans text-xs text-fg-subtle">From</span>}
              <span className={cx("font-bold tracking-tight", price === null ? "text-sm font-medium text-fg-muted" : "text-action-ink", feature ? "text-2xl" : "text-lg")}>{formatPrice(price)}</span>
              {price !== null && <span className="ml-1 font-sans text-[11px] text-fg-subtle">{site.priceNote}</span>}
              {!family && listPrice && discount > 0 && (
                <s className="ml-1.5 text-xs text-fg-subtle" aria-label={`Previous price ${formatPrice(listPrice)}`}>
                  {formatPrice(listPrice)}
                </s>
              )}
            </p>
            {family && <p className="shrink-0 text-xs text-fg-muted">{family.count} options</p>}
          </div>
          {!family && (
            <p className="text-xs">
              <span className={cx("inline-flex items-center gap-1.5 font-medium", AVAILABILITY_TONE[status])}>
                <span className="size-1.5 rounded-full bg-current" aria-hidden />
                {AVAILABILITY_TEXT[status]}
              </span>
            </p>
          )}
          {family ? (
            <span className="flex h-9 w-full items-center justify-center rounded-store-sm bg-action text-[13px] font-semibold text-on-action transition-colors group-hover/card:bg-action-hover">Choose option</span>
          ) : (
            <AddToBasketButton variant="card" productId={product.id} name={product.name} availability={status} />
          )}
        </div>
      </div>
    </article>
  );
}

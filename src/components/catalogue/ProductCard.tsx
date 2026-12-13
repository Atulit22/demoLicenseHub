import Link from "next/link";
import { ArrowRight, Check } from "lucide-react";
import { cardFacts, discountPercent, effectiveAvailability, formatPrice, isOrderable } from "@/lib/format";
import { cx } from "@/lib/cx";
import { site } from "@/lib/site";
import type { ProductView } from "@/types/catalogue";
import { AddToBasketButton } from "@/components/basket/AddToBasketButton";
import { CompareButton } from "@/components/compare/CompareButton";
import { WishlistButton } from "@/components/wishlist/WishlistButton";
import { artFields, artworkTag, boxSpecFor, usesFlatArtwork } from "@/lib/catalogue/boxArt";
import { BrandMark, ProductArtwork } from "./ProductArtwork";
import { ProductBox3D } from "./ProductBox3D";

/**
 * Marketplace product card: a product-specific artwork scene on top, then publisher, name, facts and price.
 * The artwork carries the personality (each brand has its own palette); everything around it is the shared
 * Tresbizz surface, so a row of mixed brands still reads as one catalogue. Only facts the catalogue states
 * are shown: no reduction or "from" price unless the data supports it. A family card offers "Choose option"
 * because the variant is chosen on the product page. `feature` is a two-column-wide variant (wider artwork, description and highlights) used once in a grid.
 *
 * The title link's ::after covers the whole card, so the card is one click target; Save, Compare and Add sit
 * above it (z-10).
 */
export function ProductCard({
  product,
  variant = "default",
  artwork = "auto",
}: {
  product: ProductView;
  variant?: "default" | "feature";
  /** "auto" (default) = flat 2D artwork for Windows and Productivity products, 3D box for the rest; "box" / "flat" force one style (Featured products pass "flat"). */
  artwork?: "box" | "flat" | "auto";
}) {
  const feature = variant === "feature";
  const status = effectiveAvailability(product);
  const listPrice = product.listPriceCents;
  const discount = discountPercent(product.priceCents, listPrice);
  const family = product.family;
  const price = family ? family.fromPriceCents : product.priceCents;
  const orderable = !family && isOrderable(product);
  const facts = cardFacts(product);
  const spec = boxSpecFor(product);
  const tag = artworkTag(product);
  const meta = [product.platforms.slice(0, 2).join(", ") || null, product.region, ...facts.secondary].filter(Boolean);

  return (
    <article
      className={cx(
        "group/card relative flex h-full overflow-hidden rounded-store border border-line bg-surface transition-[transform,border-color,box-shadow] duration-200 ease-out hover:-translate-y-0.5 hover:border-line-strong hover:shadow-raised motion-reduce:transform-none",
        "flex-col",
      )}
    >
      <div className="relative shrink-0">
        {(artwork === "auto" ? usesFlatArtwork(product) : artwork === "flat") ? (
          <ProductArtwork product={artFields(product)} className={feature ? "min-[560px]:aspect-[16/7]" : undefined} />
        ) : (
          <div
            className="relative isolate flex items-center justify-center overflow-hidden px-6 pb-3 pt-6"
            style={{ background: `radial-gradient(120% 90% at 50% 38%, ${spec.from}55 0%, transparent 62%), linear-gradient(180deg, #14161c, #0a0a0d)` }}
          >
            <ProductBox3D product={artFields(product)} className={feature ? "w-[58%] max-w-[15rem]" : "w-[66%] max-w-[12.5rem]"} />
            {tag && <span className="absolute right-3 top-3 rounded-store-sm bg-black/55 px-2 py-1 font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-white backdrop-blur-[2px]">{tag}</span>}
          </div>
        )}
        {discount > 0 && <span className="absolute left-3 top-3 rounded-store-sm bg-action px-1.5 py-0.5 text-xs font-bold text-on-action">−{discount}%</span>}
        <div className="absolute bottom-2.5 right-2.5 flex gap-1">
          <WishlistButton variant="icon" productId={product.id} name={product.name} />
          <CompareButton variant="icon" productId={product.id} name={product.name} />
        </div>
      </div>

      <div className={cx("flex min-w-0 flex-1 flex-col", feature ? "p-5 sm:p-6" : "p-4")}>
        <div className="flex items-center gap-2">
          <BrandMark product={{ name: product.name, publisher: product.publisher, category: product.category }} />
          <p className="truncate font-mono text-[11px] uppercase tracking-[0.08em] text-fg-subtle">{product.publisher.name}</p>
        </div>

        <h3 className={cx("mt-3 line-clamp-2 font-semibold leading-snug tracking-tight text-fg", feature ? "text-xl" : "text-[17px]")}>
          <Link
            href={`/products/${product.slug}`}
            className="transition-colors after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-primary"
          >
            {product.name}
          </Link>
        </h3>
        {product.variantLabel && !family && <p className="mt-1 truncate text-sm text-fg-muted">{product.variantLabel}</p>}
        {feature && product.description && <p className="mt-3 line-clamp-3 text-sm text-fg-muted">{product.description}</p>}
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

        {meta.length > 0 && <p className="mt-2 line-clamp-1 text-xs text-fg-subtle">{meta.join(" · ")}</p>}

        <div className="mt-auto flex items-end justify-between gap-3 border-t border-line pt-4">
          <div className="min-w-0">
            {price !== null ? (
              <p className="whitespace-nowrap tabular-nums">
                {family && <span className="mr-1 text-xs text-fg-subtle">From</span>}
                <span className={cx("font-semibold tracking-tight text-fg", feature ? "text-2xl" : "text-xl")}>{formatPrice(price)}</span>
                {!family && listPrice && discount > 0 && (
                  <s className="ml-2 text-xs text-fg-subtle" aria-label={`Previous price ${formatPrice(listPrice)}`}>
                    {formatPrice(listPrice)}
                  </s>
                )}
                <span className="mt-0.5 block text-[11px] text-fg-subtle">{site.priceNote}</span>
              </p>
            ) : (
              <p className="text-sm text-fg-muted">
                {status === "unavailable" || status === "out-of-stock" ? "Unavailable" : "Reference listing"}
                <span className="mt-0.5 block text-[11px] text-fg-subtle">Not yet available to order</span>
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-3">
            {orderable && <AddToBasketButton variant="compact" productId={product.id} name={product.name} availability={status} />}
            <span className="inline-flex items-center gap-1 text-sm font-medium text-fg-muted transition-colors group-hover/card:text-fg">
              {family ? "Options" : "View"}
              <ArrowRight className="size-4 transition-transform duration-200 group-hover/card:translate-x-0.5 motion-reduce:transform-none" aria-hidden />
            </span>
          </div>
        </div>
      </div>
    </article>
  );
}

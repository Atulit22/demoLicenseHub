import Link from "next/link";
import { ArrowRight, Check } from "lucide-react";
import { LICENCE_TYPE_LABEL, describeTerm, describeUsage, formatPrice, stockLevel } from "@/lib/catalogue";
import { cx } from "@/lib/cx";
import { site } from "@/lib/site";
import type { ProductView } from "@/types/catalogue";
import { AddToBasketButton } from "@/components/basket/AddToBasketButton";
import { CompareButton } from "@/components/compare/CompareButton";
import { WishlistButton } from "@/components/wishlist/WishlistButton";
import { ProductVisual } from "./ProductVisual";

const STOCK_TEXT = { "in-stock": "In stock", low: "Low stock", out: "Out of stock" } as const;
const STOCK_TONE = { "in-stock": "text-success", low: "text-warning", out: "text-danger" } as const;

/**
 * Priority: visual, name, price, licence information. `feature` is a wider, horizontal variant
 * used once in a grid to give the catalogue some rhythm; both share the same content and links.
 */
export function ProductCard({ product, variant = "default" }: { product: ProductView; variant?: "default" | "feature" }) {
  const level = stockLevel(product.stock);
  const feature = variant === "feature";
  const listPrice = product.listPriceCents;
  const discountPercent = listPrice && listPrice > product.priceCents ? Math.round((1 - product.priceCents / listPrice) * 100) : 0;
  return (
    <article
      className={cx(
        "group/card relative flex h-full overflow-hidden rounded-store border border-line bg-surface transition-[border-color,box-shadow] duration-200 hover:border-line-strong hover:shadow-raised has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary",
        feature ? "flex-col sm:flex-row" : "flex-col",
      )}
    >
      <ProductVisual
        category={product.category.slug}
        className={cx("shrink-0", feature ? "h-44 border-b border-line sm:h-auto sm:min-h-full sm:w-[46%] sm:border-b-0 sm:border-r" : "h-36 border-b border-line")}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <div className={cx("flex flex-1 flex-col gap-3", feature ? "p-5" : "p-4")}>
          <div>
            <div className="flex items-center justify-between gap-2">
              <p className="min-w-0 truncate text-xs font-medium text-fg-muted">{product.publisher.name}</p>
              <div className="flex shrink-0 items-center">
                <WishlistButton productId={product.slug} name={product.name} />
                <CompareButton productId={product.slug} name={product.name} className="-mr-1.5" />
              </div>
            </div>
            <h3
              className={cx(
                "mt-0.5 font-semibold leading-snug tracking-tight transition-[transform,color] duration-200 group-hover/card:translate-x-0.5 group-hover/card:text-primary motion-reduce:transform-none",
                feature ? "text-xl" : "text-base",
              )}
            >
              {product.name}
            </h3>
            <p className={cx("mt-1.5 text-sm text-fg-muted", feature ? "line-clamp-3" : "line-clamp-2")}>{product.description}</p>
            {feature && product.features && (
              <ul className="mt-4 space-y-1.5 text-sm text-fg-muted">
                {product.features.slice(0, 3).map((f) => (
                  <li key={f} className="flex gap-2">
                    <Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
                    <span>{f}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="mt-auto space-y-0.5">
            <p className="text-sm font-medium">
              {LICENCE_TYPE_LABEL[product.licenceType]} · {product.region}
            </p>
            <p className="font-mono text-xs text-fg-muted">
              {describeUsage(product.devices, product.users)} · {describeTerm(product.termMonths)}
            </p>
          </div>
        </div>

        <div className={cx("space-y-3 border-t border-line", feature ? "px-5 py-4" : "px-4 py-3.5")}>
          <div className="flex items-end justify-between gap-3">
            <div>
              <p className="text-xs text-fg-subtle">{site.priceLabel}</p>
              <p className="font-mono tabular-nums">
                <span className={cx("font-semibold tracking-tight text-action-ink", feature ? "text-2xl" : "text-xl")}>{formatPrice(product.priceCents)}</span>{" "}
                <span className="text-xs text-fg-subtle">excl. VAT</span>
              </p>
              {listPrice && discountPercent > 0 && (
                <p className="mt-0.5 flex items-center gap-1.5 text-xs">
                  <s className="font-mono text-fg-subtle" aria-label={`Previous price ${formatPrice(listPrice)}`}>{formatPrice(listPrice)}</s>
                  <span className="rounded-store-sm bg-action-soft px-1.5 py-0.5 font-semibold text-action-ink">−{discountPercent}%</span>
                </p>
              )}
            </div>
            <p className="text-right text-xs">
              <span className="block text-fg-subtle">{site.availabilityNote}</span>
              <span className={cx("inline-flex items-center gap-1.5 font-medium", STOCK_TONE[level])}>
                <span className="size-1.5 rounded-full bg-current" aria-hidden />
                {STOCK_TEXT[level]}
              </span>
            </p>
          </div>
          <div className="flex items-center justify-between gap-3">
            {/* The one link in the card. Its ::after stretches over the whole card, so the card is clickable. */}
            <Link
              href={`/products/${product.slug}`}
              aria-label={`View details: ${product.name}`}
              className="flex items-center gap-1 text-sm font-medium text-primary transition-colors duration-200 after:absolute after:inset-0 group-hover/card:text-primary-hover focus-visible:outline-none"
            >
              View details
              <ArrowRight className="size-4 transition-transform duration-200 group-hover/card:translate-x-1 motion-reduce:transform-none" aria-hidden />
            </Link>
            <AddToBasketButton variant="compact" productId={product.slug} name={product.name} inStock={product.stock > 0} />
          </div>
        </div>
      </div>
    </article>
  );
}

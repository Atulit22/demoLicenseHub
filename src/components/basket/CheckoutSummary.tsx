"use client";

import Link from "next/link";
import { ProductVisual } from "@/components/catalogue/ProductVisual";
import { Button, ButtonLink } from "@/components/ui/Button";
import { formatPrice } from "@/lib/format";
import { BasketTotals } from "./BasketTotals";
import { useBasket } from "./BasketProvider";

/** Read-only order summary for the demo checkout. There is no payment form, by design. */
export function CheckoutSummary() {
  const { ready, lines, itemCount, subtotalCents, vatCents, totalCents, openDrawer } = useBasket();

  if (!ready) return <div className="h-64 rounded-store bg-surface-muted" aria-hidden />;

  if (lines.length === 0) {
    return (
      <div className="rounded-store border border-dashed border-line-strong bg-surface px-6 py-12 text-center">
        <p className="font-medium">Your basket is empty</p>
        <p className="mt-1 text-sm text-fg-muted">Add software licences from the catalogue to see an order summary here.</p>
        <ButtonLink href="/products" className="mt-5">
          Browse software
        </ButtonLink>
      </div>
    );
  }

  return (
    <section aria-labelledby="order-summary" className="rounded-store border border-line bg-surface">
      <div className="flex items-center justify-between gap-4 border-b border-line px-5 py-4">
        <h2 id="order-summary" className="text-lg font-semibold tracking-tight">
          Order summary <span className="text-sm font-normal text-fg-muted">· {itemCount} {itemCount === 1 ? "item" : "items"}</span>
        </h2>
        <button type="button" onClick={openDrawer} className="text-sm text-fg-muted underline hover:text-fg">
          Edit basket
        </button>
      </div>

      <ul className="divide-y divide-line px-5">
        {lines.map(({ product, quantity, lineTotalCents }) => (
          <li key={product.id} className="flex items-center gap-4 py-4">
            <ProductVisual category={product.category} className="size-14 shrink-0 rounded-store-sm border border-line" />
            <div className="min-w-0 flex-1">
              <p className="text-xs text-fg-muted">{product.publisher}</p>
              <Link href={`/products/${product.slug}`} className="block break-words text-sm font-semibold hover:text-primary hover:underline">
                {product.name}
              </Link>
              <p className="font-mono text-xs text-fg-subtle">
                {quantity} × {formatPrice(product.priceCents)} · Demo price, excl. VAT
              </p>
            </div>
            <p className="shrink-0 font-mono text-sm tabular-nums">{formatPrice(lineTotalCents)}</p>
          </li>
        ))}
      </ul>

      <div className="space-y-4 border-t border-line bg-surface-muted px-5 py-4">
        <BasketTotals subtotalCents={subtotalCents} vatCents={vatCents} totalCents={totalCents} />
        <Button type="button" size="lg" disabled className="w-full">
          Place order (disabled in this demo)
        </Button>
        <p className="text-xs text-fg-subtle">Payments are disabled in this demonstration. No real order will be placed and nothing is charged.</p>
      </div>
    </section>
  );
}

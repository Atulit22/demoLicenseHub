"use client";

import Link from "next/link";
import { Minus, Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ProductVisual } from "@/components/catalogue/ProductVisual";
import { ButtonLink } from "@/components/ui/Button";
import { MAX_QUANTITY } from "@/lib/basket/store";
import { formatPrice } from "@/lib/format";
import { BasketTotals } from "./BasketTotals";
import { useBasket } from "./BasketProvider";

const iconButton =
  "grid size-8 place-items-center rounded-store-sm border border-line-strong bg-surface text-fg transition-colors hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-40";

/**
 * Right-hand basket drawer on a native modal <dialog>: the browser traps focus, makes the rest of the
 * page inert, closes on Escape and returns focus to whatever opened it. The provider owns open/closed.
 */
export function BasketDrawer() {
  const { isOpen, closeDrawer, lines, itemCount, subtotalCents, updateQuantity, removeItem, clearBasket, error, commerceOpen } = useBasket();
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (isOpen && !dialog.open) dialog.showModal();
    else if (!isOpen && dialog.open) dialog.close();
  }, [isOpen]);

  // Stop the page behind the drawer from scrolling.
  useEffect(() => {
    document.documentElement.style.overflow = isOpen ? "hidden" : "";
    return () => {
      document.documentElement.style.overflow = "";
    };
  }, [isOpen]);

  return (
    <dialog
      ref={ref}
      aria-labelledby="basket-title"
      onClose={closeDrawer}
      onClick={(e) => {
        if (e.target === e.currentTarget) closeDrawer(); // a click on the backdrop
      }}
      className="m-0 ml-auto h-dvh max-h-none w-full max-w-none translate-x-full flex-col border-0 border-l border-line bg-surface p-0 text-fg shadow-raised transition-[transform,overlay,display] transition-discrete duration-200 ease-out backdrop:bg-fg/40 open:flex open:translate-x-0 starting:open:translate-x-full sm:max-w-[28rem]"
    >
      <div className="brand-gradient-bg h-0.5 shrink-0" aria-hidden />
      <header className="flex shrink-0 items-center justify-between gap-4 border-b border-line px-5 py-4">
        <div>
          <h2 id="basket-title" className="text-lg font-semibold tracking-tight">
            Basket
          </h2>
          <p className="text-sm text-fg-muted" aria-live="polite">
            {itemCount} {itemCount === 1 ? "item" : "items"}
          </p>
        </div>
        <button type="button" onClick={closeDrawer} aria-label="Close basket" className={iconButton}>
          <X className="size-4" aria-hidden />
        </button>
      </header>

      {lines.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center px-8 text-center">
          <p className="text-base font-semibold">Your basket is empty</p>
          <p className="mt-1 text-sm text-fg-muted">Add software licences from the catalogue to see them here.</p>
          <ButtonLink href="/products" onClick={closeDrawer} className="mt-6">
            Browse software
          </ButtonLink>
        </div>
      ) : (
        <>
          <ul className="min-h-0 flex-1 divide-y divide-line overflow-y-auto overscroll-contain px-5">
            {lines.map(({ product, quantity, lineTotalCents }) => (
              <li key={product.id} className="flex gap-3 py-4">
                <ProductVisual category={product.category} className="size-16 shrink-0 rounded-store-sm border border-line" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-mono text-[11px] uppercase tracking-[0.08em] text-fg-subtle">{product.publisher}</p>
                      <Link href={`/products/${product.slug}`} onClick={closeDrawer} className="line-clamp-2 break-words text-sm font-semibold leading-snug hover:text-primary hover:underline">
                        {product.name}
                      </Link>
                    </div>
                    <p className="shrink-0 font-mono text-sm tabular-nums">{formatPrice(lineTotalCents)}</p>
                  </div>
                  <p className="mt-0.5 font-mono text-xs text-fg-subtle">{formatPrice(product.priceCents)} each · excl. VAT</p>
                  <div className="mt-3 flex items-center justify-between gap-3">
                    <div role="group" aria-label={`Quantity of ${product.name}`} className="flex items-center gap-2">
                      <button type="button" onClick={() => updateQuantity(product.id, quantity - 1)} disabled={quantity <= 1} aria-label={`Decrease quantity of ${product.name}`} className={iconButton}>
                        <Minus className="size-4" aria-hidden />
                      </button>
                      <output aria-live="polite" className="min-w-6 text-center font-mono text-sm tabular-nums">
                        {quantity}
                      </output>
                      <button type="button" onClick={() => updateQuantity(product.id, quantity + 1)} disabled={quantity >= MAX_QUANTITY} aria-label={`Increase quantity of ${product.name}`} className={iconButton}>
                        <Plus className="size-4" aria-hidden />
                      </button>
                    </div>
                    <button type="button" onClick={() => removeItem(product.id)} aria-label={`Remove ${product.name} from basket`} className="text-sm text-fg-muted underline hover:text-fg">
                      Remove
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>

          <footer className="shrink-0 space-y-4 border-t border-line bg-surface-muted px-5 py-4">
            {error && <p role="alert" className="text-sm text-danger">{error}</p>}
            <BasketTotals subtotalCents={subtotalCents} />
            <ButtonLink href="/checkout" onClick={closeDrawer} size="lg" className="w-full">
              Continue to checkout
            </ButtonLink>
            <div className="flex items-center justify-between gap-3 text-xs text-fg-subtle">
              <span>{commerceOpen ? "Prices are confirmed at checkout" : "Your basket is saved on this device"}</span>
              {/* Re-keyed on open/close so an unanswered "Clear basket?" never lingers. */}
              <ClearBasket key={String(isOpen)} onConfirm={clearBasket} />
            </div>
          </footer>
        </>
      )}
    </dialog>
  );
}

/** Two-step inline confirmation: no second modal. */
function ClearBasket({ onConfirm }: { onConfirm: () => void | Promise<unknown> }) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button type="button" onClick={() => setAsking(true)} className="text-fg-muted underline hover:text-fg">
        Clear basket
      </button>
    );
  }
  return (
    <span className="flex items-center gap-3 text-fg">
      Remove everything?
      <button type="button" onClick={onConfirm} className="font-medium text-danger underline">
        Yes, clear
      </button>
      <button type="button" onClick={() => setAsking(false)} className="text-fg-muted underline hover:text-fg">
        Cancel
      </button>
    </span>
  );
}

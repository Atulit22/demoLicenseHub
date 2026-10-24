"use client";

import { Check, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { cx } from "@/lib/cx";
import { useBasket } from "./BasketProvider";

const FEEDBACK_MS = 1600;

/**
 * `compact` is the small action on product cards; `full` is the primary button on the product page.
 * Out-of-stock (demo availability) products cannot be added.
 */
export function AddToBasketButton({ productId, name, inStock, variant = "full", className }: { productId: string; name: string; inStock: boolean; variant?: "compact" | "full"; className?: string }) {
  const { addItem, getItemQuantity, openDrawer } = useBasket();
  const [justAdded, setJustAdded] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const inBasket = getItemQuantity(productId);
  const add = () => {
    addItem(productId);
    setJustAdded(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setJustAdded(false), FEEDBACK_MS);
  };

  if (variant === "compact") {
    return (
      <button
        type="button"
        onClick={add}
        disabled={!inStock}
        aria-label={inStock ? `Add ${name} to basket` : `${name} is out of stock`}
        className={cx(
          // z-10 keeps the button above the card's stretched "View details" link
          "relative z-10 inline-flex h-8 items-center gap-1 rounded-store-sm border px-2.5 text-sm font-medium transition-colors duration-150 active:translate-y-px disabled:cursor-not-allowed disabled:opacity-50",
          justAdded ? "border-success bg-success-soft text-success" : "border-transparent bg-action text-on-action hover:bg-action-hover",
          className,
        )}
      >
        {justAdded ? <Check className="size-4" aria-hidden /> : <Plus className="size-4" aria-hidden />}
        {justAdded ? "Added" : "Add"}
      </button>
    );
  }

  return (
    <div className={className}>
      <Button type="button" size="lg" onClick={add} disabled={!inStock} className="w-full">
        {justAdded && <Check className="size-4" aria-hidden />}
        {!inStock ? "Out of stock" : justAdded ? "Added to basket" : "Add to basket"}
      </Button>
      <p role="status" className="mt-2 min-h-5 text-xs text-fg-muted">
        {inBasket > 0 && (
          <>
            {inBasket} in your basket ·{" "}
            <button type="button" onClick={openDrawer} className="font-medium text-primary underline">
              View basket
            </button>
          </>
        )}
      </p>
    </div>
  );
}

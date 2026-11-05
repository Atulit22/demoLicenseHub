"use client";

import { ShoppingBasket } from "lucide-react";
import { useBasket } from "./BasketProvider";

/** Header trigger. Shows total quantity (2 + 1 = 3), not the number of distinct products. */
export function BasketButton({ className }: { className?: string }) {
  const { itemCount, openDrawer, isOpen, commerceOpen } = useBasket();
  // No basket while the shop is not taking orders (there is nothing that could be ordered).
  if (commerceOpen === false) return null;
  return (
    <button
      type="button"
      onClick={openDrawer}
      aria-haspopup="dialog"
      aria-expanded={isOpen}
      aria-label={`Basket, ${itemCount} ${itemCount === 1 ? "item" : "items"}`}
      className={className}
    >
      <ShoppingBasket className="size-4" aria-hidden />
      <span className="sr-only">Basket</span>
      <span className="font-mono text-xs">({itemCount})</span>
    </button>
  );
}

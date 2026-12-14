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
      <span className="relative inline-flex">
        <ShoppingBasket className="size-[1.125rem]" aria-hidden />
        {itemCount > 0 && (
          <span
            data-testid="basket-count"
            className="absolute -right-2.5 -top-2 grid h-4 min-w-4 place-items-center rounded-full bg-primary px-1 text-[10px] font-bold leading-none text-on-primary"
            aria-hidden
          >
            {itemCount > 99 ? "99+" : itemCount}
          </span>
        )}
      </span>
      <span className="sr-only">Basket</span>
    </button>
  );
}

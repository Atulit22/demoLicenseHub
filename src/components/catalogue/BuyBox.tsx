"use client";

import { Minus, Plus } from "lucide-react";
import { useState } from "react";
import { AddToBasketButton } from "@/components/basket/AddToBasketButton";
import { CompareButton } from "@/components/compare/CompareButton";
import { WishlistButton } from "@/components/wishlist/WishlistButton";
import { MAX_QUANTITY } from "@/lib/basket/store";
import { canPurchase } from "@/lib/format";
import type { AvailabilityStatus } from "@/types/catalogue";

const stepper =
  "grid size-10 place-items-center rounded-store-sm border border-line-strong bg-surface text-fg transition-colors hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-40";

/**
 * Quantity, add to basket, save and compare for exactly one purchasable variant. The id passed in is
 * the variant's own, so the basket always receives the item that is on screen. Keyed by id on the
 * page, so choosing another variant starts again at quantity 1.
 */
export function BuyBox({ productId, name, availability }: { productId: string; name: string; availability: AvailabilityStatus }) {
  const [quantity, setQuantity] = useState(1);
  const canBuy = canPurchase(availability);
  return (
    <div>
      {canBuy && (
        <div className="mb-3 flex items-center gap-3">
          <span id={`qty-${productId}`} className="text-sm text-fg-muted">
            Quantity
          </span>
          <div role="group" aria-labelledby={`qty-${productId}`} className="flex items-center gap-2">
            <button type="button" onClick={() => setQuantity((q) => Math.max(1, q - 1))} disabled={quantity <= 1} aria-label="Decrease quantity" className={stepper}>
              <Minus className="size-4" aria-hidden />
            </button>
            <output aria-live="polite" className="min-w-8 text-center font-mono text-base tabular-nums">
              {quantity}
            </output>
            <button type="button" onClick={() => setQuantity((q) => Math.min(MAX_QUANTITY, q + 1))} disabled={quantity >= MAX_QUANTITY} aria-label="Increase quantity" className={stepper}>
              <Plus className="size-4" aria-hidden />
            </button>
          </div>
        </div>
      )}
      <AddToBasketButton productId={productId} name={name} availability={availability} quantity={quantity} />
      <div className="mb-1 grid gap-2 sm:grid-cols-2">
        <WishlistButton productId={productId} name={name} variant="full" />
        <CompareButton productId={productId} name={name} variant="full" />
      </div>
    </div>
  );
}

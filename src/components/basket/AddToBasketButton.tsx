"use client";

import { Check, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { cx } from "@/lib/cx";
import { AVAILABILITY_TEXT, canPurchase } from "@/lib/format";
import type { AvailabilityStatus } from "@/types/catalogue";
import { useBasket } from "./BasketProvider";

const FEEDBACK_MS = 1600;

/**
 * `compact` is the small action on product cards; `full` is the primary button on the product page.
 * Only products the availability model allows (see canPurchase) can be added.
 */
export function AddToBasketButton({ productId, name, availability, quantity = 1, variant = "full", className }: { productId: string; name: string; availability: AvailabilityStatus; quantity?: number; variant?: "compact" | "card" | "full"; className?: string }) {
  const inStock = canPurchase(availability);
  const unavailableText = AVAILABILITY_TEXT[availability];
  const { addItem, getItemQuantity, openDrawer, commerceOpen, error } = useBasket();
  const router = useRouter();
  // Ordering switched off on the server: no Add buttons at all, and the product says why. (null = still asking: a disabled button, no flash of "Add".)
  const closed = commerceOpen === false;
  const canClick = inStock && commerceOpen === true;
  const [justAdded, setJustAdded] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const inBasket = getItemQuantity(productId);
  const add = async () => {
    if (!(await addItem(productId, quantity))) return; // the server refused (see `error`): no "Added" feedback
    setJustAdded(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setJustAdded(false), FEEDBACK_MS);
  };

  // Buy now: put this quantity in the basket, then go straight to checkout (the basket is the same one: nothing else is bypassed).
  const [going, setGoing] = useState(false);
  const buyNow = async () => {
    if (going) return;
    setGoing(true);
    if (await addItem(productId, quantity)) router.push("/checkout");
    else setGoing(false); // the server refused (see `error`): stay here
  };

  if (closed) {
    if (variant === "compact") return null;
    if (variant === "card") return <p className={cx("relative z-10 text-center text-[13px] text-fg-muted", className)}>Not available to order</p>;
    return (
      <div className={className}>
        <p role="status" className="rounded-store-sm border border-line bg-surface-muted px-4 py-3 text-sm font-medium">
          Not available to order
          <span className="mt-0.5 block text-xs font-normal text-fg-muted">Online ordering isn’t open yet, so nothing can be added to a basket.</span>
        </p>
      </div>
    );
  }

  if (variant === "card") {
    return (
      <button
        type="button"
        onClick={add}
        disabled={!canClick}
        aria-label={inStock ? `Add ${name} to basket` : `${name}: ${unavailableText.toLowerCase()}`}
        className={cx(
          // z-10 keeps the button above the card's stretched product link
          "relative z-10 inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-store-sm border px-3 text-[13px] font-semibold transition-colors duration-150 active:translate-y-px disabled:cursor-not-allowed disabled:border-line disabled:bg-surface-muted disabled:text-fg-subtle",
          justAdded ? "border-success bg-success-soft text-success" : "border-transparent bg-action text-on-action hover:bg-action-hover",
          className,
        )}
      >
        {justAdded ? <Check className="size-4" aria-hidden /> : inStock && <Plus className="size-4" aria-hidden />}
        {!inStock ? unavailableText : justAdded ? "Added" : "Add to basket"}
      </button>
    );
  }

  if (variant === "compact") {
    return (
      <button
        type="button"
        onClick={add}
        disabled={!canClick}
        aria-label={inStock ? `Add ${name} to basket` : `${name}: ${unavailableText.toLowerCase()}`}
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
      <Button type="button" size="lg" onClick={add} disabled={!canClick} className="w-full">
        {justAdded && <Check className="size-4" aria-hidden />}
        {!inStock ? unavailableText : justAdded ? "Added to basket" : "Add to basket"}
      </Button>
      {canClick && (
        <Button type="button" size="lg" variant="outline" onClick={buyNow} disabled={going} className="mt-2 w-full">
          {going ? "Going to checkout…" : "Buy now"}
        </Button>
      )}
      {!inStock && (
        <Link href={`/account/support/new?quote=${encodeURIComponent(name)}&ref=${encodeURIComponent(productId)}`} className="mt-3 flex h-11 w-full items-center justify-center rounded-store-sm border border-line-strong text-sm font-semibold hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
          Request a quotation
        </Link>
      )}
      <p role="status" className="mt-2 min-h-5 text-xs text-fg-muted">
        {error && <span className="block text-danger">{error}</span>}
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

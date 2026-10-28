"use client";

import { Heart } from "lucide-react";
import { useState } from "react";
import { cx } from "@/lib/cx";
import { useWishlist } from "./WishlistProvider";

/**
 * `compact` is the small text control on product cards; `full` is the outlined button on the product
 * page. Both are plain <button>s over the shared wishlist state. The screen-reader message is empty
 * until the visitor acts, so nothing is announced on page load.
 */
export function WishlistButton({ productId, name, variant = "compact", className }: { productId: string; name: string; variant?: "compact" | "full" | "icon"; className?: string }) {
  const { isInWishlist, toggleWishlist } = useWishlist();
  const [announce, setAnnounce] = useState("");
  const saved = isInWishlist(productId);

  const toggle = () => {
    toggleWishlist(productId);
    setAnnounce(saved ? `${name} removed from wishlist` : `${name} saved to wishlist`);
  };
  const label = saved ? `Remove ${name} from wishlist` : `Save ${name} to wishlist`;

  return (
    <>
      <button
        type="button"
        onClick={toggle}
        aria-label={label}
        className={cx(
          // z-10 keeps the button above the card's stretched "View details" link
          "relative z-10 inline-flex items-center gap-1.5 rounded-store-sm text-sm font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
          variant === "icon"
            ? cx("size-7 justify-center border border-line bg-surface/95", saved ? "text-primary" : "text-fg-muted hover:text-fg")
            : variant === "compact"
            ? cx("-mr-1.5 h-8 px-1.5", saved ? "text-primary" : "text-fg-muted hover:text-fg")
            : cx("h-10 w-full justify-center border", saved ? "border-primary bg-surface text-primary" : "border-line-strong bg-surface text-fg hover:bg-surface-muted"),
          className,
        )}
      >
        <Heart className={cx("transition-colors duration-150", variant === "icon" ? "size-3.5" : "size-4", saved && "fill-current")} aria-hidden />
        {variant === "icon" ? null : variant === "compact" ? (saved ? "Saved" : "Save") : saved ? "Saved to wishlist" : "Save to wishlist"}
      </button>
      <span role="status" className="sr-only">
        {announce}
      </span>
    </>
  );
}

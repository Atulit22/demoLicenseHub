"use client";

import { ArrowLeftRight, Check } from "lucide-react";
import { useState } from "react";
import { cx } from "@/lib/cx";
import { useCompare } from "./CompareProvider";

/**
 * `compact` is the small text control on product cards; `full` is the outlined button on the product
 * page. When three products are already selected, an unselected button stays focusable but is marked
 * aria-disabled; activating it explains the limit instead of silently doing nothing.
 */
export function CompareButton({ productId, name, variant = "compact", className }: { productId: string; name: string; variant?: "compact" | "full" | "icon"; className?: string }) {
  const { isInCompare, isFull, max, toggleCompare } = useCompare();
  const [announce, setAnnounce] = useState("");
  const selected = isInCompare(productId);
  const blocked = isFull && !selected;

  const toggle = () => {
    if (blocked) {
      setAnnounce(`You can compare up to ${max} products. Remove a product to add another.`);
      toggleCompare(productId); // raises the shared limit notice
      return;
    }
    toggleCompare(productId);
    setAnnounce(selected ? `${name} removed from comparison` : `${name} added to comparison`);
  };
  const label = selected
    ? `Remove ${name} from comparison`
    : blocked
      ? `Compare limit reached. Remove a product to add ${name} to comparison`
      : `Add ${name} to comparison`;
  const compact = variant === "compact";
  const icon = variant === "icon";
  const text = compact ? (selected ? "Comparing" : "Compare") : selected ? "In comparison" : blocked ? "Compare limit reached" : "Add to comparison";

  return (
    <>
      <button
        type="button"
        onClick={toggle}
        aria-label={label}
        aria-disabled={blocked || undefined}
        title={blocked ? `Compare up to ${max} products` : undefined}
        className={cx(
          // z-10 keeps the button above the card's stretched "View details" link
          "relative z-10 inline-flex items-center gap-1.5 rounded-store-sm text-sm font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
          icon
            ? cx("size-7 justify-center border border-line bg-surface/95", selected ? "text-primary" : blocked ? "text-fg-subtle" : "text-fg-muted hover:text-fg")
            : compact
            ? cx("h-8 px-1.5", selected ? "text-primary" : blocked ? "text-fg-subtle" : "text-fg-muted hover:text-fg")
            : cx("h-10 w-full justify-center border", selected ? "border-primary bg-surface text-primary" : blocked ? "border-line bg-surface text-fg-subtle" : "border-line-strong bg-surface text-fg hover:bg-surface-muted"),
          className,
        )}
      >
        {selected ? <Check className={icon ? "size-3.5" : "size-4"} aria-hidden /> : <ArrowLeftRight className={icon ? "size-3.5" : "size-4"} aria-hidden />}
        {icon ? null : text}
      </button>
      <span role="status" className="sr-only">
        {announce}
      </span>
    </>
  );
}

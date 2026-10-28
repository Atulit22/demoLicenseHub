import { cx } from "@/lib/cx";

/**
 * Typographic publisher name. Deliberately plain type, not a logo, so nothing can be mistaken for a
 * publisher's mark.
 */
export function PublisherWordmark({ name, className }: { name: string; className?: string }) {
  return <span className={cx("font-semibold tracking-tight text-fg", className)}>{name}</span>;
}

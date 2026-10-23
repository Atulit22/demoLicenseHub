import { cx } from "@/lib/cx";

/**
 * Typographic wordmark for the sample publishers: "Demo" in a light weight, the rest in semibold.
 * Deliberately not a logo, so nothing can be mistaken for a real company mark.
 */
export function PublisherWordmark({ name, className }: { name: string; className?: string }) {
  const rest = name.replace(/^Demo/, "");
  return (
    <span className={cx("tracking-tight", className)}>
      <span className="font-normal text-fg-muted">Demo</span>
      <span className="font-semibold text-fg">{rest}</span>
    </span>
  );
}

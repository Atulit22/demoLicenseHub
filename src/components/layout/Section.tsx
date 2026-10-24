import type { ReactNode } from "react";
import { cx } from "@/lib/cx";

type Tone = "page" | "surface" | "grid" | "hero" | "navy";

const tones: Record<Tone, string> = {
  page: "bg-bg",
  surface: "bg-surface-muted border-y border-line",
  grid: "bg-surface bg-grid border-b border-line",
  hero: "hero-bg border-b border-line",
  navy: "relative overflow-hidden bg-dark text-bg",
};

/** Full-bleed band with a centred container. Alternating tones give the page structure. */
export function Section({ tone = "page", id, className, tight = false, children }: { tone?: Tone; id?: string; className?: string; tight?: boolean; children: ReactNode }) {
  return (
    <section id={id} className={cx(tones[tone], "scroll-mt-6 lg:scroll-mt-24", className)}>
      <div className={cx("store-container", tight ? "py-8 sm:py-10 lg:py-12" : "py-10 sm:py-14")}>{children}</div>
    </section>
  );
}

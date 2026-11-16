import Link from "next/link";
import { ArrowRight } from "lucide-react";

export function SectionHeader({ title, description, href, linkLabel, eyebrow, centered = false }: { title: string; description?: string; href?: string; linkLabel?: string; eyebrow?: string; centered?: boolean }) {
  return (
    <div className={centered ? "mb-6 flex flex-col items-center text-center" : "mb-6 flex items-end justify-between gap-4"}>
      <div>
        {eyebrow && <p className="mb-2 font-mono text-xs tracking-[0.08em] text-fg-subtle">{eyebrow}</p>}
        <h2 className="font-serif text-2xl font-medium tracking-tight sm:text-[2rem] sm:leading-tight">{title}</h2>
        {description && <p className={centered ? "mx-auto mt-1 max-w-2xl text-sm text-fg-muted" : "mt-1 max-w-2xl text-sm text-fg-muted"}>{description}</p>}
      </div>
      {href && (
        <Link href={href} className="hidden shrink-0 items-center gap-1 text-sm font-medium text-primary hover:underline sm:inline-flex">
          {linkLabel ?? "View all"} <ArrowRight className="size-4" aria-hidden />
        </Link>
      )}
    </div>
  );
}

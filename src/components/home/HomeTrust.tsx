import { Building2, GitCompareArrows, Heart, ListFilter, type LucideIcon } from "lucide-react";
import { ButtonLink } from "@/components/ui/Button";
import { site } from "@/lib/site";

// Statements the storefront really backs: each one is a feature that exists today. No delivery, payment or support
// promises appear here because none are implemented yet.
const PRINCIPLES: Array<[LucideIcon, string, string]> = [
  [ListFilter, "Licence terms up front", "Type, term, region and devices are stated on every listing, not buried in a description."],
  [Building2, "Browse by publisher", "Filter the catalogue by the company that publishes the software, or by category."],
  [GitCompareArrows, "Compare side by side", "Put up to three products next to each other before you decide."],
  [Heart, "Save for later", "Keep a basket and a saved list on this device while you make up your mind."],
];

const STAGES = [
  { label: "Discover", copy: "Browse by category or publisher.", line: "bg-tb-orange" },
  { label: "Compare", copy: "Read the licence terms, side by side.", line: "bg-tb-magenta" },
  { label: "Decide", copy: "Add what fits to your basket.", line: "bg-tb-blue" },
] as const;

/** Light section: why the catalogue can be trusted to be read at face value. Trust Blue marks the principles. */
export function HomeTrust() {
  return (
    <section className="border-y border-line bg-surface-muted">
      <div className="store-container grid gap-12 py-16 sm:py-20 lg:grid-cols-[minmax(0,22rem)_1fr] lg:gap-20">
        <div>
          <p className="flex items-center gap-2 font-mono text-xs tracking-[0.08em] text-fg-subtle">
            <span className="h-px w-6 bg-tb-blue" aria-hidden />
            WHY {site.name.toUpperCase()}
          </p>
          <h2 className="mt-4 font-serif text-3xl font-medium leading-tight tracking-tight sm:text-4xl">Software you can read before you buy.</h2>
          <p className="mt-4 text-fg-muted">Prices exclude VAT. {site.vatNote}.</p>
          <ButtonLink href="/help" variant="outline" size="lg" className="mt-7">
            Help centre
          </ButtonLink>
        </div>
        <ul className="grid gap-x-12 gap-y-9 sm:grid-cols-2">
          {PRINCIPLES.map(([Icon, title, detail]) => (
            <li key={title} className="border-t border-line-strong pt-5">
              <Icon className="size-5 text-trust" aria-hidden />
              <h3 className="mt-3 text-base font-semibold">{title}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-fg-muted">{detail}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/** Dark closing statement: the brand's journey (orange, magenta, blue) as the three steps of using the site. */
export function BrandStatement() {
  return (
    <section className="bg-dark-ink text-white">
      <div className="store-container py-16 sm:py-24">
        <h2 className="max-w-3xl text-balance font-serif text-3xl font-medium leading-[1.12] tracking-tight sm:text-5xl">
          A marketplace for software, where the terms are never the small print.
        </h2>
        <ol className="mt-12 grid gap-8 sm:grid-cols-3 sm:gap-10">
          {STAGES.map((s, i) => (
            <li key={s.label}>
              <span className={`block h-0.5 w-full ${s.line}`} aria-hidden />
              <p className="mt-4 font-mono text-xs tracking-[0.08em] text-on-dark-muted">{String(i + 1).padStart(2, "0")}</p>
              <p className="mt-1 text-lg font-semibold">{s.label}</p>
              <p className="mt-1 text-sm text-on-dark-muted">{s.copy}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

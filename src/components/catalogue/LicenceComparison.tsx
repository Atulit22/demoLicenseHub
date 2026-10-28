import Link from "next/link";
import { ArrowRight, CalendarClock, Infinity as InfinityIcon, Recycle, type LucideIcon } from "lucide-react";
import { cx } from "@/lib/cx";

type Option = {
  type: string;
  title: string;
  icon: LucideIcon;
  summary: string;
  bar: string;
  rows: Array<[string, string]>;
  count: number;
};

/** The licence types in the catalogue laid out like purchasing options: same rows, so they can be compared at a glance. */
export function LicenceComparison({ counts }: { counts: Record<string, number> }) {
  const options: Option[] = [
    {
      type: "subscription",
      title: "Subscription",
      icon: CalendarClock,
      summary: "A licence for a fixed term, such as one year.",
      bar: "bg-primary",
      rows: [["Term", "Fixed, e.g. 1 year"], ["After the term", "Renew to keep access"], ["Listed as", "Subscription"]],
      count: counts.subscription ?? 0,
    },
    {
      type: "perpetual",
      title: "Perpetual",
      icon: InfinityIcon,
      summary: "A one-time licence with no expiry date.",
      bar: "bg-fg",
      rows: [["Term", "No expiry"], ["After the term", "Nothing to renew"], ["Listed as", "Perpetual licence"]],
      count: counts.perpetual ?? 0,
    },
    {
      type: "second-hand",
      title: "Second-hand",
      icon: Recycle,
      summary: "A pre-owned perpetual licence, listed separately.",
      bar: "bg-brand-orange",
      rows: [["Term", "No expiry"], ["After the term", "Nothing to renew"], ["Listed as", "Second-hand licence"]],
      count: counts["second-hand"] ?? 0,
    },
  ];

  // Only licence types the catalogue actually holds are shown.
  const present = options.filter((o) => o.count > 0);
  return (
    <ul className={cx("grid overflow-hidden rounded-store border border-line bg-surface md:divide-x md:divide-line", present.length >= 3 ? "md:grid-cols-3" : "md:grid-cols-2")}>
      {present.map((o) => (
        <li key={o.type} className="group/opt relative flex flex-col border-b border-line last:border-b-0 md:border-b-0">
          <span className={cx("h-1 w-full", o.bar)} aria-hidden />
          <div className="flex flex-1 flex-col p-5">
            <div className="flex items-center gap-3">
              <o.icon className="size-5 text-fg-muted transition-colors group-hover/opt:text-fg" aria-hidden />
              <h3 className="text-lg font-semibold tracking-tight">{o.title}</h3>
            </div>
            <p className="mt-2 text-sm text-fg-muted">{o.summary}</p>
            <dl className="mt-5 flex-1 border-t border-line text-sm">
              {o.rows.map(([k, v]) => (
                <div key={k} className="flex justify-between gap-3 border-b border-line py-2.5">
                  <dt className="text-fg-muted">{k}</dt>
                  <dd className="text-right font-medium">{v}</dd>
                </div>
              ))}
            </dl>
            <Link
              href={`/products?type=${o.type}`}
              className="mt-5 inline-flex items-center justify-between gap-2 rounded-store-sm border border-line-strong px-4 py-2.5 text-sm font-medium transition-colors duration-150 hover:border-fg hover:bg-fg hover:text-bg"
            >
              <span>
                View licences <span className="font-mono text-xs opacity-70">· {o.count}</span>
              </span>
              <ArrowRight className="size-4 transition-transform duration-200 group-hover/opt:translate-x-1" aria-hidden />
            </Link>
          </div>
        </li>
      ))}
    </ul>
  );
}

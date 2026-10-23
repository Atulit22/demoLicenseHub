import Link from "next/link";
import { footerGroups, site } from "@/lib/site";

export function SiteFooter() {
  return (
    <footer className="border-t border-line bg-surface">
      <div className="store-container grid gap-10 py-10 sm:grid-cols-2 lg:grid-cols-[1.4fr_1fr_1fr_1fr]">
        <div className="space-y-2 sm:col-span-2 lg:col-span-1">
          <p className="font-semibold">{site.name}</p>
          <p className="max-w-xs text-sm text-fg-muted">{site.footerLine}</p>
          <p className="max-w-xs text-sm text-fg-muted">{site.footerEvaluation}</p>
        </div>
        {footerGroups.map((group) => (
          <nav key={group.title} aria-label={group.title}>
            <h2 className="mb-3 text-sm font-semibold">{group.title}</h2>
            <ul className="space-y-2 text-sm text-fg-muted">
              {group.links.map((link) => (
                <li key={link.href}>
                  <Link href={link.href} className="hover:text-fg hover:underline">
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        ))}
      </div>
      <div className="border-t border-line">
        <p className="store-container py-4 text-xs text-fg-subtle">{site.footerDetails}</p>
      </div>
    </footer>
  );
}

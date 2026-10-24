import Link from "next/link";
import { footerGroups, site } from "@/lib/site";

export function SiteFooter() {
  return (
    <footer className="bg-dark-footer text-white">
      <div className="header-gradient-bg h-[3px]" aria-hidden />
      <div className="store-container grid gap-10 py-10 sm:grid-cols-2 lg:grid-cols-[1.4fr_1fr_1fr_1fr]">
        <div className="space-y-2 sm:col-span-2 lg:col-span-1">
          <p className="font-semibold">{site.name}</p>
          <p className="max-w-xs text-sm text-on-dark-muted">{site.footerLine}</p>
          <p className="max-w-xs text-sm text-on-dark-muted">{site.footerEvaluation}</p>
        </div>
        {footerGroups.map((group) => (
          <nav key={group.title} aria-label={group.title}>
            <h2 className="mb-3 text-sm font-semibold">{group.title}</h2>
            <ul className="space-y-2 text-sm text-on-dark-muted">
              {group.links.map((link) => (
                <li key={link.href}>
                  <Link href={link.href} className="hover:text-tb-orange hover:underline">
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        ))}
      </div>
      <div className="border-t border-white/10">
        <p className="store-container py-4 text-xs text-slate-400">{site.footerDetails}</p>
      </div>
    </footer>
  );
}

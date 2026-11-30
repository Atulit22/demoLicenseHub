import Link from "next/link";
import { footerGroups, legalNav, site } from "@/lib/site";
import { sellerLines, type SellerDetails } from "@/lib/sellerDetails";

/** `seller`: the public details from Admin > Settings (see lib/sellerDetails.ts); null while they stream in. Unset fields are omitted. */
export function SiteFooter({ seller = null }: { seller?: SellerDetails | null }) {
  const company = seller ? sellerLines(seller, { contact: false }) : [];
  return (
    <footer className="bg-dark-footer text-white">
      <div className="header-gradient-bg h-[3px]" aria-hidden />
      <div className="store-container grid gap-10 py-10 sm:grid-cols-2 lg:grid-cols-[1.4fr_1fr_1fr_1fr]">
        <div className="space-y-2 sm:col-span-2 lg:col-span-1">
          <p className="text-lg font-bold tracking-tight">{seller?.tradingName || site.name}</p>
          <p className="max-w-xs text-sm text-on-dark-muted">{site.tagline}</p>
          {seller?.supportEmail && (
            <p className="text-sm">
              <a href={`mailto:${seller.supportEmail}`} className="text-on-dark-muted hover:text-tb-orange hover:underline">
                {seller.supportEmail}
              </a>
            </p>
          )}
          {seller?.supportPhone && (
            <p className="text-sm">
              <a href={`tel:${seller.supportPhone.replace(/[^\d+]/g, "")}`} className="text-on-dark-muted hover:text-tb-orange hover:underline">
                {seller.supportPhone}
              </a>
            </p>
          )}
        </div>
        {footerGroups.map((group) => (
          <nav key={group.title} aria-label={group.title}>
            <h2 className="mb-3 text-sm font-semibold">{group.title}</h2>
            <ul className="space-y-2 text-sm text-on-dark-muted">
              {group.links.map((link) => (
                <li key={link.href}>
                  <Link href={link.href} className="inline-block py-1 hover:text-tb-orange hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-tb-orange">
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        ))}
      </div>
      <div className="border-t border-white/10">
        <div className="store-container flex flex-wrap items-center justify-between gap-x-6 gap-y-1 py-4 text-xs text-slate-400">
          <p>© {site.name}</p>
          <nav aria-label="Legal">
            <ul className="flex flex-wrap gap-x-4">
              {legalNav.map((l) => (
                <li key={l.href}>
                  <Link href={l.href} className="inline-block py-1 hover:text-tb-orange hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-tb-orange">
                    {l.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          {company.length > 0 && <p>{company.join(" · ")}</p>}
          <p>Prices exclude VAT. {site.vatNote}.</p>
          <p className="basis-full">{site.trademarkNotice}</p>
        </div>
      </div>
    </footer>
  );
}

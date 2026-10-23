import Link from "next/link";
import { Suspense } from "react";
import { Globe, KeyRound, User } from "lucide-react";
import { BasketButton } from "@/components/basket/BasketButton";
import { mainNav, notYetAvailable, site } from "@/lib/site";
import { HeaderSearch } from "./HeaderSearch";
import { CompareLink } from "@/components/compare/CompareCount";
import { WishlistLink } from "@/components/wishlist/WishlistCount";
import { MobileMenu } from "./MobileMenu";
import { NavLinks } from "./NavLinks";

// Display classes stay out of the shared string so responsive `hidden` utilities always win.
const util = "h-10 items-center gap-1.5 rounded-store-sm px-2.5 text-sm text-fg-subtle cursor-not-allowed";
const divider = "mx-1.5 hidden h-5 w-px bg-line xl:block";

// Language, currency and account are inert placeholders until their phases. Search and basket are live.
export function SiteHeader() {
  return (
    <header className="relative z-30 border-b border-line bg-surface shadow-header lg:sticky lg:top-0">
      <div className="brand-gradient-bg h-0.5" aria-hidden />
      <div className="store-container">
        <div className="flex h-14 items-center gap-3 lg:h-[4.5rem] lg:gap-4 xl:gap-7">
          <Suspense fallback={<span className="size-10 lg:hidden" aria-hidden />}>
            <MobileMenu />
          </Suspense>
          <Link href="/" className="group/brand flex items-center gap-2.5" aria-label={`${site.brand} Demo, home`}>
            <span className="relative grid size-9 place-items-center overflow-hidden rounded-store-sm bg-fg text-bg" aria-hidden>
              <KeyRound className="size-[1.125rem] transition-transform duration-200 group-hover/brand:-rotate-12" />
              <span className="brand-gradient-bg absolute inset-x-0 bottom-0 h-[3px]" />
            </span>
            <span className="text-lg font-semibold tracking-tight">{site.brand}</span>
            <span className="rounded-store-sm bg-surface-muted px-1.5 py-0.5 font-mono text-[0.6875rem] font-medium tracking-[0.08em] text-fg-muted">
              DEMO
            </span>
          </Link>
          <Suspense fallback={<StaticNav />}>
            <NavLinks />
          </Suspense>
          <div className="hidden min-w-0 flex-1 lg:block lg:max-w-xl">
            <HeaderSearch id="search-desktop" />
          </div>
          <div className="ml-auto flex items-center lg:ml-0">
            <button type="button" disabled title={notYetAvailable} aria-label="Language: English (not available yet)" className={`${util} hidden xl:inline-flex`}>
              <Globe className="size-4" aria-hidden /> EN
            </button>
            <button type="button" disabled title={notYetAvailable} aria-label="Currency: EUR (not available yet)" className={`${util} hidden xl:inline-flex`}>
              EUR
            </button>
            <span className={divider} aria-hidden />
            <button type="button" disabled title={notYetAvailable} aria-label="Account (not available yet)" className={`${util} hidden xl:inline-flex`}>
              <User className="size-4" aria-hidden /> Account
            </button>
            <WishlistLink className="hidden h-10 items-center gap-1.5 rounded-store-sm px-2.5 text-sm text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg lg:inline-flex" />
            <CompareLink className="hidden h-10 items-center gap-1.5 rounded-store-sm px-2.5 text-sm text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg lg:inline-flex" />
            <BasketButton className="h-10 items-center gap-1.5 rounded-store-sm px-2.5 text-sm text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg inline-flex" />
          </div>
        </div>
        <div className="pb-3 lg:hidden">
          <HeaderSearch id="search-mobile" />
        </div>
      </div>
    </header>
  );
}

/** Same links without the current-page marker; shown while the client navigation hydrates. */
function StaticNav() {
  return (
    <nav aria-label="Main" className="hidden lg:block">
      <ul className="flex gap-1">
        {mainNav.map((item) => (
          <li key={item.href}>
            <Link href={item.href} className="block px-3 py-[1.625rem] text-sm font-medium text-fg-muted hover:text-fg">
              {item.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

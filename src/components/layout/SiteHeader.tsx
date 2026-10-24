import Link from "next/link";
import { Suspense } from "react";
import { ChevronDown, KeyRound } from "lucide-react";
import { BasketButton } from "@/components/basket/BasketButton";
import { CompareLink } from "@/components/compare/CompareCount";
import { WishlistLink } from "@/components/wishlist/WishlistCount";
import { buildNavMenus } from "@/lib/navigation";
import { notYetAvailable, site } from "@/lib/site";
import { HeaderSearch } from "./HeaderSearch";
import { MegaNav, StaticMegaNav } from "./MegaNav";
import { MobileMenu } from "./MobileMenu";

const control = "h-10 items-center gap-1.5 rounded-store-sm px-2.5 text-sm text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg";
// Language and currency are inert placeholders until their phases; search, saved, compare and basket are live.
const inert = "hidden h-10 cursor-not-allowed items-center gap-1 rounded-store-sm px-2 text-sm text-fg-subtle xl:inline-flex";

/** Header = main row (brand, search, utilities) + desktop category bar with mega menus. Below lg the mobile menu replaces the bar. */
export function SiteHeader() {
  const menus = buildNavMenus();
  return (
    <header className="relative z-30 border-b border-line bg-surface shadow-header lg:sticky lg:top-0">
      <div className="header-gradient-bg h-[3px]" aria-hidden />
      <div className="store-container">
        <div className="flex h-14 items-center gap-3 lg:h-[4.25rem] lg:gap-6 xl:gap-10">
          <Suspense fallback={<span className="size-10 lg:hidden" aria-hidden />}>
            <MobileMenu menus={menus} />
          </Suspense>
          <Link href="/" className="group/brand flex shrink-0 items-center gap-2.5" aria-label={`${site.brand} Demo, home`}>
            <span className="relative grid size-9 place-items-center overflow-hidden rounded-store-sm bg-tb-channel text-white" aria-hidden>
              <KeyRound className="size-[1.125rem] transition-transform duration-200 group-hover/brand:-rotate-12" />
              <span className="header-gradient-bg absolute inset-x-0 bottom-0 h-[3px]" />
            </span>
            <span className="text-xl font-bold tracking-tight text-fg">
              {site.brand.slice(0, -3)}
              <span className="header-gradient-text">{site.brand.slice(-3)}</span>
            </span>
            <span className="rounded-store-sm bg-surface-muted px-1.5 py-0.5 font-mono text-[0.6875rem] font-medium tracking-[0.08em] text-fg-muted">DEMO</span>
          </Link>
          <div className="hidden min-w-0 flex-1 lg:block lg:max-w-3xl">
            <HeaderSearch id="search-desktop" />
          </div>
          <div className="ml-auto flex shrink-0 items-center lg:ml-0">
            <button type="button" disabled title={notYetAvailable} aria-label="Language: English (not available yet)" className={inert}>
              EN <ChevronDown className="size-3.5" aria-hidden />
            </button>
            <button type="button" disabled title={notYetAvailable} aria-label="Currency: EUR (not available yet)" className={inert}>
              EUR <ChevronDown className="size-3.5" aria-hidden />
            </button>
            <WishlistLink className={`hidden lg:inline-flex ${control}`} />
            <CompareLink className={`hidden lg:inline-flex ${control}`} />
            <BasketButton className={`inline-flex ${control}`} />
          </div>
        </div>
        <div className="pb-3 lg:hidden">
          <HeaderSearch id="search-mobile" placeholder="Search software and licences" />
        </div>
      </div>
      <div className="hidden lg:block">
        <Suspense fallback={<StaticMegaNav menus={menus} />}>
          <MegaNav menus={menus} />
        </Suspense>
      </div>
    </header>
  );
}

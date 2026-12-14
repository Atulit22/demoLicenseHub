import Link from "next/link";
import { Suspense } from "react";
import { KeyRound } from "lucide-react";
import { AccountMenu } from "@/components/auth/AccountMenu";
import { BasketButton } from "@/components/basket/BasketButton";
import { buildNavMenus } from "@/lib/navigation";
import { site } from "@/lib/site";
import { HeaderSearch } from "./HeaderSearch";
import { MegaNav, StaticMegaNav } from "./MegaNav";
import { MobileMenu } from "./MobileMenu";
import { SearchToggle } from "./SearchToggle";

const control = "h-10 items-center gap-1.5 rounded-store-sm px-2.5 text-sm text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg";

/** Shown while the navigation (read from PostgreSQL) loads: the brand row at the final height, so nothing jumps. */
export function SiteHeaderFallback() {
  return (
    <header className="relative z-30 border-b border-line bg-surface shadow-header lg:sticky lg:top-0" aria-hidden>
      <div className="header-gradient-bg h-[3px]" />
      <div className="store-container">
        <div className="flex h-14 items-center lg:h-16">
          <span className="text-xl font-bold tracking-tight text-fg">{site.brand}</span>
        </div>
        <div className="h-[3.25rem] lg:hidden" />
      </div>
    </header>
  );
}

/**
 * One compact commerce row: logo, the six category menus, then search, account and basket. From xl the
 * menus sit in the row; between lg and xl they drop to a second line; below lg the mobile menu and an
 * always-visible search row are used. Menu panels and the search panel are positioned against the header.
 */
export async function SiteHeader() {
  const menus = await buildNavMenus();
  return (
    <header className="relative z-30 border-b border-line bg-surface shadow-header lg:sticky lg:top-0">
      <div className="header-gradient-bg h-[3px]" aria-hidden />
      <div className="store-container">
        <div className="flex flex-wrap items-center gap-x-3 xl:flex-nowrap xl:gap-x-6">
          <div className="flex h-14 items-center gap-3 lg:h-16 xl:shrink-0">
            <Suspense fallback={<span className="size-10 lg:hidden" aria-hidden />}>
              <MobileMenu menus={menus} />
            </Suspense>
            <Link href="/" className="group/brand flex shrink-0 items-center gap-2.5" aria-label={`${site.brand}, home`}>
              <span className="relative grid size-9 place-items-center overflow-hidden rounded-store-sm bg-tb-channel text-white" aria-hidden>
                <KeyRound className="size-[1.125rem] transition-transform duration-200 group-hover/brand:-rotate-12" />
                <span className="header-gradient-bg absolute inset-x-0 bottom-0 h-[3px]" />
              </span>
              <span className="text-xl font-bold tracking-tight text-fg">
                {site.brand.slice(0, 4)}
                <span className="header-gradient-text">{site.brand.slice(4)}</span>
              </span>
            </Link>
          </div>
          <Suspense fallback={<StaticMegaNav menus={menus} />}>
            <MegaNav menus={menus} />
          </Suspense>
          <div className="ml-auto flex h-14 shrink-0 items-center gap-0.5 lg:h-16">
            <SearchToggle />
            <AccountMenu />
            <BasketButton className={`inline-flex ${control}`} />
          </div>
        </div>
        <div className="pb-3 lg:hidden">
          <HeaderSearch id="search-mobile" placeholder="Search software and licences" />
        </div>
      </div>
    </header>
  );
}

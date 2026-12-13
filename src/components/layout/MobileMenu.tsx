"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, Menu, X } from "lucide-react";
import { notYetAvailable, site } from "@/lib/site";
import { formatPrice } from "@/lib/format";
import { cx } from "@/lib/cx";
import type { NavMenu } from "@/lib/navigation";
import { CompareMenuCount } from "@/components/compare/CompareCount";
import { WishlistMenuCount } from "@/components/wishlist/WishlistCount";

const row = "flex items-baseline gap-1.5 py-3 text-base";

/**
 * Disclosure menu for small screens: the same menus as the desktop mega menu, as collapsible groups.
 * Closes on navigation (open state is tied to the path) and on Escape.
 */
export function MobileMenu({ menus }: { menus: NavMenu[] }) {
  const pathname = usePathname();
  const [openAt, setOpenAt] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const open = openAt === pathname;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpenAt(null);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  const plain = (href: string, label: ReactNode) => (
    <li className="border-b border-line">
      <Link href={href} aria-current={pathname === href ? "page" : undefined} className={cx(row, pathname === href ? "font-medium text-fg" : "text-fg-muted")}>
        {label}
      </Link>
    </li>
  );

  return (
    <div className="lg:hidden">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="mobile-menu"
        aria-label={open ? "Close menu" : "Open menu"}
        onClick={() => setOpenAt(open ? null : pathname)}
        className="-ml-2 grid size-10 place-items-center rounded-store-sm text-fg hover:bg-surface-muted"
      >
        {open ? <X className="size-5" aria-hidden /> : <Menu className="size-5" aria-hidden />}
      </button>
      <div
        id="mobile-menu"
        hidden={!open}
        className="absolute inset-x-0 top-full z-30 max-h-[calc(100dvh-8rem)] overflow-y-auto overscroll-contain border-b border-line bg-surface shadow-[0_8px_16px_-12px_rgb(0_0_0/0.25)]"
      >
        {/* The panel's contents exist only while it is open: closed, they were ~120 duplicate links and ~100 KB of HTML on every page (the desktop mega menu already carries the crawlable links). */}
        {open && <nav aria-label="Main" className="store-container py-1">
          <ul>
            {plain("/products", "All products")}
            {menus.map((menu) => {
              const isOpen = expanded === menu.id;
              return (
                <li key={menu.id} className="border-b border-line">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    aria-controls={`mobile-group-${menu.id}`}
                    onClick={() => setExpanded(isOpen ? null : menu.id)}
                    className="flex w-full items-center justify-between py-3 text-left text-base font-medium text-fg"
                  >
                    {menu.label}
                    <ChevronDown className={cx("size-4 text-fg-subtle transition-transform duration-200 motion-reduce:transition-none", isOpen && "rotate-180")} aria-hidden />
                  </button>
                  <div id={`mobile-group-${menu.id}`} hidden={!isOpen} className="pb-3">
                    {isOpen && <>
                    <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-fg-subtle">By Category</p>
                    <ul className="mb-4 flex flex-wrap gap-2">
                      {menu.categoryLinks.map((link) => (
                        <li key={link.label}>
                          <Link href={link.href} className="inline-flex min-h-9 items-center rounded-store-sm border border-line-strong px-3 text-sm text-fg-muted">
                            {link.label}
                          </Link>
                        </li>
                      ))}
                    </ul>
                    <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-fg-subtle">Featured</p>
                    {menu.sections.map((section, i) => (
                      <div key={section.title ?? i} className="mb-2 last:mb-0">
                        {section.title && <p className="mt-2 text-sm font-semibold text-fg">{section.title}</p>}
                        <ul>
                          {section.links.map((link) => (
                            <li key={link.label}>
                              <Link href={link.href} className="block py-2 pl-3 text-sm text-fg-muted">
                                {link.label}
                              </Link>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                    {menu.promo && (
                      <Link href={menu.promo.href} className="mt-2 block rounded-store border border-line bg-surface-muted p-3 text-sm">
                        <span className="block text-xs font-semibold text-fg-muted">{menu.promo.eyebrow}</span>
                        <span className="block font-semibold">{menu.promo.title}</span>
                        <span className="block text-xs text-fg-muted">{menu.promo.priceCents !== null ? `${formatPrice(menu.promo.priceCents)} ${site.priceNote}` : "Price not available yet"}</span>
                      </Link>
                    )}
                    <Link href={menu.viewAll.href} className="mt-3 block py-1 pl-3 text-sm font-semibold text-primary">
                      {menu.viewAll.label} {menu.label} →
                    </Link>
                    </>}
                  </div>
                </li>
              );
            })}
            {plain("/wishlist", <>Saved products <WishlistMenuCount /></>)}
            {plain("/compare", <>Compare <CompareMenuCount /></>)}
          </ul>
          <p className="py-3 text-xs text-fg-subtle">Language and currency: {notYetAvailable.toLowerCase()}.</p>
        </nav>}
      </div>
    </div>
  );
}


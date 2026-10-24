"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, Menu, X } from "lucide-react";
import { notYetAvailable } from "@/lib/site";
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
        <nav aria-label="Main" className="store-container py-1">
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
                    {menu.columns.map((col, i) => (
                      <div key={col.title ?? i} className="mb-3 last:mb-0">
                        {col.title && (
                          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-fg-subtle">
                            {col.href ? <Link href={col.href} className="hover:text-primary">{col.title}</Link> : col.title}
                          </p>
                        )}
                        <ul>
                          {col.links.map((link) => (
                            <li key={link.href}>
                              <Link href={link.href} className="flex items-baseline justify-between gap-3 py-2 pl-3 text-sm text-fg-muted">
                                <span>{link.label}</span>
                                {link.hint && <span className="text-xs text-fg-subtle">{link.hint}</span>}
                              </Link>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                    <Link href={menu.footer.href} className="block py-1 pl-3 text-sm font-semibold text-primary">
                      {menu.footer.label} →
                    </Link>
                  </div>
                </li>
              );
            })}
            {plain("/wishlist", <>Saved products <WishlistMenuCount /></>)}
            {plain("/compare", <>Compare <CompareMenuCount /></>)}
          </ul>
          <p className="py-3 text-xs text-fg-subtle">Language, currency and account: {notYetAvailable.toLowerCase()}.</p>
        </nav>
      </div>
    </div>
  );
}


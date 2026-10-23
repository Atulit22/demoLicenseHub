"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Menu, X } from "lucide-react";
import { mainNav, notYetAvailable } from "@/lib/site";
import { cx } from "@/lib/cx";
import { CompareMenuCount } from "@/components/compare/CompareCount";
import { WishlistMenuCount } from "@/components/wishlist/WishlistCount";

/** Disclosure menu for small screens. Closes on navigation (open state is tied to the path) and on Escape. */
export function MobileMenu() {
  const pathname = usePathname();
  const [openAt, setOpenAt] = useState<string | null>(null);
  const open = openAt === pathname;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpenAt(null);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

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
        className="absolute inset-x-0 top-full z-30 border-b border-line bg-surface shadow-[0_8px_16px_-12px_rgb(0_0_0/0.25)]"
      >
        <nav aria-label="Main" className="store-container py-2">
          <ul>
            {mainNav.map((item) => {
              const current = pathname === item.href || pathname.startsWith(`${item.href}/`);
              return (
                <li key={item.href} className="border-b border-line last:border-b-0">
                  <Link
                    href={item.href}
                    aria-current={current ? "page" : undefined}
                    className={cx("block py-3 text-base", current ? "font-medium text-fg" : "text-fg-muted")}
                  >
                    {item.label}
                  </Link>
                </li>
              );
            })}
            <li className="border-b border-line last:border-b-0">
              <Link
                href="/wishlist"
                aria-current={pathname === "/wishlist" ? "page" : undefined}
                className={cx("flex items-baseline gap-1.5 py-3 text-base", pathname === "/wishlist" ? "font-medium text-fg" : "text-fg-muted")}
              >
                Saved products <WishlistMenuCount />
              </Link>
            </li>
            <li className="border-b border-line last:border-b-0">
              <Link
                href="/compare"
                aria-current={pathname === "/compare" ? "page" : undefined}
                className={cx("flex items-baseline gap-1.5 py-3 text-base", pathname === "/compare" ? "font-medium text-fg" : "text-fg-muted")}
              >
                Compare <CompareMenuCount />
              </Link>
            </li>
          </ul>
          <p className="border-t border-line py-3 text-xs text-fg-subtle">
            Language, currency and account: {notYetAvailable.toLowerCase()}.
          </p>
        </nav>
      </div>
    </div>
  );
}

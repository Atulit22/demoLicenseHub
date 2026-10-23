"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { mainNav } from "@/lib/site";
import { cx } from "@/lib/cx";

/** Desktop navigation. Client-side only to mark the current section. */
export function NavLinks() {
  const pathname = usePathname();
  return (
    <nav aria-label="Main" className="hidden lg:block">
      <ul className="flex gap-1">
        {mainNav.map((item) => {
          const current = pathname === item.href || pathname.startsWith(`${item.href}/`);
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={current ? "page" : undefined}
                className={cx(
                  "group/nav relative block px-3 py-[1.625rem] text-sm font-medium transition-colors",
                  current ? "text-fg" : "text-fg-muted hover:text-fg",
                )}
              >
                {item.label}
                <span
                  className={cx(
                    "absolute inset-x-3 bottom-0 h-0.5 origin-left bg-primary transition-transform duration-200",
                    current ? "scale-x-100" : "scale-x-0 group-hover/nav:scale-x-100 group-hover/nav:bg-line-strong",
                  )}
                  aria-hidden
                />
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

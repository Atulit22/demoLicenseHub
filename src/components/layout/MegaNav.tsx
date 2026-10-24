"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { cx } from "@/lib/cx";
import type { NavMenu } from "@/lib/navigation";

const CLOSE_DELAY_MS = 140;

const triggerBase = "group/nav relative flex items-center gap-1 px-3.5 py-3 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary";
const underline = "bg-tb-orange absolute inset-x-3.5 bottom-0 h-[3px] origin-left transition-transform duration-200 motion-reduce:transition-none";

function isCurrent(menu: NavMenu, pathname: string, category: string | null): boolean {
  if (menu.paths.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return true;
  return pathname === "/products" && category !== null && menu.categories.includes(category);
}

/**
 * Desktop category bar with mega menus. Opens on mouse hover and on click/Enter/Space; closes on
 * Escape, outside click, focus leaving, mouse leaving and navigation. Panels are absolutely
 * positioned under the bar, so opening one never moves the page. Below lg the mobile menu is used.
 */
export function MegaNav({ menus }: { menus: NavMenu[] }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const category = search.get("category");
  const routeKey = `${pathname}?${search.toString()}`;

  // Open state is tied to the route it was opened on, so navigating closes the menu without an effect.
  const [open, setOpen] = useState<{ id: string; at: string } | null>(null);
  const openId = open?.at === routeKey ? open.id : null;
  const rootRef = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const show = (id: string) => {
    clearTimeout(timer.current);
    setOpen({ id, at: routeKey });
  };
  const hideSoon = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(null), CLOSE_DELAY_MS);
  };

  useEffect(() => {
    if (!openId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(null);
      document.getElementById(`mega-trigger-${openId}`)?.focus();
    };
    const onPointer = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(null);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [openId]);

  const allProductsCurrent = pathname === "/products" && !category;

  return (
    <div
      ref={rootRef}
      className="relative border-t border-line bg-surface-muted"
      onMouseEnter={() => clearTimeout(timer.current)}
      onMouseLeave={hideSoon}
      onBlur={(e) => {
        if (!rootRef.current?.contains(e.relatedTarget as Node | null)) setOpen(null);
      }}
    >
      <div className="store-container flex items-center justify-between">
        <nav aria-label="Main">
          <ul className="-ml-3.5 flex">
            {menus.map((menu) => {
              const isOpen = openId === menu.id;
              const current = isCurrent(menu, pathname, category);
              return (
                <li key={menu.id}>
                  <button
                    type="button"
                    id={`mega-trigger-${menu.id}`}
                    aria-expanded={isOpen}
                    aria-controls={`mega-panel-${menu.id}`}
                    onClick={() => (isOpen ? setOpen(null) : show(menu.id))}
                    onPointerEnter={(e) => e.pointerType === "mouse" && show(menu.id)}
                    className={cx(triggerBase, isOpen || current ? "text-fg" : "text-fg hover:text-primary")}
                    {...(current ? { "data-current": "true" } : {})}
                  >
                    {menu.label}
                    <ChevronDown className={cx("size-3.5 transition-transform duration-200 motion-reduce:transition-none", isOpen && "rotate-180")} aria-hidden />
                    <span className={cx(underline, isOpen || current ? "scale-x-100" : "scale-x-0 group-hover/nav:scale-x-100 group-hover/nav:opacity-40")} aria-hidden />
                  </button>
                  <section
                    id={`mega-panel-${menu.id}`}
                    aria-label={menu.label}
                    hidden={openId !== menu.id}
                    className="absolute inset-x-0 top-full z-40 border-b border-line bg-surface shadow-[0_12px_24px_-16px_rgb(14_26_56/0.35)]"
                  >
                    <div className="store-container max-h-[calc(100dvh-11rem)] overflow-y-auto py-6">
                      <div className="grid gap-x-10 gap-y-6" style={{ gridTemplateColumns: `repeat(${menu.columns.length}, minmax(0, 1fr))` }}>
                        {menu.columns.map((col, i) => (
                          <div key={col.title ?? i} className="min-w-0">
                            {col.title && (
                              <p className="mb-2 border-b border-line pb-2 text-sm font-semibold text-fg">
                                {col.href ? (
                                  <Link href={col.href} className="hover:text-primary hover:underline">
                                    {col.title}
                                  </Link>
                                ) : (
                                  col.title
                                )}
                              </p>
                            )}
                            <ul>
                              {col.links.map((link) => (
                                <li key={link.href}>
                                  <Link href={link.href} className="flex items-baseline justify-between gap-3 py-1.5 text-sm text-fg-muted transition-colors hover:text-primary">
                                    <span className="min-w-0 truncate">{link.label}</span>
                                    {link.hint && <span className="shrink-0 text-xs text-fg-subtle">{link.hint}</span>}
                                  </Link>
                                </li>
                              ))}
                            </ul>
                          </div>
                        ))}
                      </div>
                      <div className="mt-5 border-t border-line pt-4">
                        <Link href={menu.footer.href} className="text-sm font-semibold text-primary hover:underline">
                          {menu.footer.label} →
                        </Link>
                      </div>
                    </div>
                  </section>
                </li>
              );
            })}
          </ul>
        </nav>
        <Link
          href="/products"
          aria-current={allProductsCurrent ? "page" : undefined}
          className={cx("relative px-3.5 py-3 text-sm font-semibold transition-colors hover:text-primary focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary", "text-fg")}
        >
          All products
          {allProductsCurrent && <span className={underline} aria-hidden />}
        </Link>
      </div>

    </div>
  );
}

/** Same bar without behaviour; shown while the client navigation hydrates, so the row keeps its height. */
export function StaticMegaNav({ menus }: { menus: NavMenu[] }) {
  return (
    <div className="border-t border-line bg-surface-muted">
      <div className="store-container">
        <ul className="-ml-3.5 flex">
          {menus.map((menu) => (
            <li key={menu.id} className="flex items-center gap-1 px-3.5 py-3 text-sm font-semibold text-fg">
              {menu.label}
              <ChevronDown className="size-3.5" aria-hidden />
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

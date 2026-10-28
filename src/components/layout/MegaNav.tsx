"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ArrowRight, ChevronDown } from "lucide-react";
import { cx } from "@/lib/cx";
import type { NavMenu } from "@/lib/navigation";
import { MenuPromo } from "./MenuPromo";

const CLOSE_DELAY_MS = 140;

const triggerBase = "group/nav relative flex items-center gap-1 whitespace-nowrap px-3 py-3.5 xl:px-2 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary";
const underline = "absolute inset-x-3 bottom-0 xl:inset-x-2 h-[3px] origin-left header-gradient-bg transition-transform duration-200 motion-reduce:transition-none";
const shell = "order-last hidden w-full border-t border-line lg:block xl:order-none xl:w-auto xl:min-w-0 xl:flex-1 xl:border-t-0";

/**
 * Desktop primary navigation with mega menus: By Category pills, grouped featured lists and a promo tile.
 * Opens on mouse hover and on click/Enter/Space/ArrowDown; closes on Escape, outside click, focus leaving,
 * mouse leaving and navigation. In the single-row layout (xl and up) the triggers use tighter padding so that all ten fit beside the
 * logo and the search, account and basket controls at the narrowest xl width with room to spare (the container is capped at 80rem). Left/Right/Home/End move between the top-level items. Panels are positioned
 * against the header (see SiteHeader), stay mounted and are inert while closed so open/close can fade.
 * Below lg the mobile menu is used.
 */
export function MegaNav({ menus }: { menus: NavMenu[] }) {
  const pathname = usePathname();
  const search = useSearchParams();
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
    const onKey = (e: globalThis.KeyboardEvent) => {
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

  const onTriggerKey = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = menus.length - 1;
    const move = (to: number) => {
      e.preventDefault();
      document.getElementById(`mega-trigger-${menus[to].id}`)?.focus();
      if (openId) show(menus[to].id);
    };
    if (e.key === "ArrowRight") move(index === last ? 0 : index + 1);
    else if (e.key === "ArrowLeft") move(index === 0 ? last : index - 1);
    else if (e.key === "Home") move(0);
    else if (e.key === "End") move(last);
    else if (e.key === "ArrowDown") {
      e.preventDefault();
      const id = menus[index].id;
      show(id);
      // Focus the first link once the panel is no longer inert.
      setTimeout(() => document.querySelector<HTMLElement>(`#mega-panel-${id} a`)?.focus(), 60);
    }
  };

  return (
    <div
      ref={rootRef}
      className={shell}
      onMouseEnter={() => clearTimeout(timer.current)}
      onMouseLeave={hideSoon}
      onBlur={(e) => {
        if (!rootRef.current?.contains(e.relatedTarget as Node | null)) setOpen(null);
      }}
    >
      <nav aria-label="Main">
        <ul className="-ml-3 flex xl:-ml-2 xl:justify-between">
          {menus.map((menu, index) => {
            const isOpen = openId === menu.id;
            const current = routeKey === menu.viewAll.href;
            const wide = menu.sections.reduce((n, s) => n + s.links.length, 0) > 8;
            return (
              <li key={menu.id}>
                <button
                  type="button"
                  id={`mega-trigger-${menu.id}`}
                  aria-expanded={isOpen}
                  aria-controls={`mega-panel-${menu.id}`}
                  onClick={() => (isOpen ? setOpen(null) : show(menu.id))}
                  onKeyDown={(e) => onTriggerKey(e, index)}
                  onPointerEnter={(e) => e.pointerType === "mouse" && show(menu.id)}
                  className={cx(triggerBase, isOpen || current ? "text-fg" : "text-fg hover:text-primary")}
                  {...(current ? { "data-current": "true" } : {})}
                >
                  {menu.label}
                  <ChevronDown className={cx("size-3.5 transition-transform duration-200 motion-reduce:transition-none", isOpen && "rotate-180")} aria-hidden />
                  <span className={cx(underline, isOpen || current ? "scale-x-100" : "scale-x-0")} aria-hidden />
                </button>
                <section
                  id={`mega-panel-${menu.id}`}
                  aria-label={menu.label}
                  inert={!isOpen}
                  className={cx(
                    "absolute inset-x-0 top-full z-40 border-b border-t border-line bg-surface text-fg shadow-[0_12px_24px_-16px_rgb(14_26_56/0.35)] transition-[opacity,transform,visibility] duration-150 ease-out motion-reduce:transition-none",
                    isOpen ? "visible translate-y-0 opacity-100" : "invisible -translate-y-1 opacity-0",
                  )}
                >
                  <div className="store-container max-h-[calc(100dvh-10rem)] overflow-y-auto py-6">
                    <div className="grid gap-x-10 gap-y-6 [grid-template-columns:minmax(0,15rem)_minmax(0,1fr)_16rem]">
                      <div>
                        <p className="mb-3 border-b border-line pb-2 text-sm font-semibold">By Category</p>
                        <ul className="flex flex-wrap gap-2">
                          {menu.categoryLinks.map((link) => (
                            <li key={link.label}>
                              <Link
                                href={link.href}
                                className="inline-flex min-h-8 items-center rounded-store-sm border border-line-strong bg-surface px-3 text-[13px] font-medium text-fg-muted transition-colors hover:border-primary hover:text-primary"
                              >
                                {link.label}
                              </Link>
                            </li>
                          ))}
                        </ul>
                      </div>
                      <div className="min-w-0">
                        <p className="mb-3 border-b border-line pb-2 text-sm font-semibold">Featured</p>
                        <div className={cx("grid gap-x-8 gap-y-4", wide && "xl:grid-cols-2")}>
                          {menu.sections.map((section, i) => (
                            <div key={section.title ?? i} className="min-w-0">
                              {section.title && <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-fg-subtle">{section.title}</p>}
                              <ul>
                                {section.links.map((link) => (
                                  <li key={link.label}>
                                    <Link
                                      href={link.href}
                                      title={link.listed ? undefined : "Not in the catalogue yet. This opens a catalogue search."}
                                      className="block truncate py-1 text-sm text-fg-muted transition-colors hover:text-primary"
                                    >
                                      {link.label}
                                    </Link>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          ))}
                        </div>
                      </div>
                      <MenuPromo promo={menu.promo} fallbackHref={menu.viewAll.href} />
                    </div>
                    <div className="mt-5 border-t border-line pt-4">
                      <Link href={menu.viewAll.href} className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline">
                        {menu.viewAll.label} {menu.label} <ArrowRight className="size-4" aria-hidden />
                      </Link>
                    </div>
                  </div>
                </section>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}

/** Same bar without behaviour; shown while the client navigation hydrates, so the row keeps its height. */
export function StaticMegaNav({ menus }: { menus: NavMenu[] }) {
  return (
    <div className={shell}>
      <ul className="-ml-3 flex xl:-ml-2 xl:justify-between">
        {menus.map((menu) => (
          <li key={menu.id} className="flex items-center gap-1 px-3 py-3.5 text-sm font-semibold text-fg xl:px-2">
            {menu.label}
            <ChevronDown className="size-3.5" aria-hidden />
          </li>
        ))}
      </ul>
    </div>
  );
}

"use client";

import { useEffect, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { HeaderSearch } from "./HeaderSearch";

/**
 * Desktop search: an icon in the header that opens a full-width search bar under it (positioned against
 * the header). Closes on Escape, on navigation and when the visitor clicks elsewhere. Below lg the header
 * keeps its always-visible search row instead.
 */
export function SearchToggle() {
  const pathname = usePathname();
  const [openAt, setOpenAt] = useState<string | null>(null);
  const open = openAt === pathname;
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    document.getElementById("search-desktop")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpenAt(null);
      buttonRef.current?.focus();
    };
    const onPointer = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpenAt(null);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="hidden lg:block">
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls="search-panel"
        aria-label={open ? "Close search" : "Search"}
        onClick={() => setOpenAt(open ? null : pathname)}
        className="inline-flex h-10 items-center rounded-store-sm px-2.5 text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg"
      >
        {open ? <X className="size-[1.125rem]" aria-hidden /> : <Search className="size-[1.125rem]" aria-hidden />}
      </button>
      <div
        id="search-panel"
        inert={!open}
        className={`absolute inset-x-0 top-full z-40 border-b border-t border-line bg-surface shadow-[0_12px_24px_-16px_rgb(14_26_56/0.35)] transition-[opacity,transform,visibility] duration-150 ease-out motion-reduce:transition-none ${open ? "visible translate-y-0 opacity-100" : "invisible -translate-y-1 opacity-0"}`}
      >
        <div className="store-container py-4">
          <div className="mx-auto max-w-3xl">
            <HeaderSearch id="search-desktop" />
          </div>
        </div>
      </div>
    </div>
  );
}

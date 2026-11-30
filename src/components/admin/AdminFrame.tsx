"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { KeyRound, LogOut, Menu, UserRound, X } from "lucide-react";
import { adminCall } from "@/lib/admin/client";
import type { NavGroup } from "@/lib/admin/nav";
import { cx } from "@/lib/cx";
import { site } from "@/lib/site";

export interface FrameUser {
  name: string;
  email: string;
  role: "admin" | "super_admin";
}

/** The most specific nav entry whose address matches, so "Licence inventory" and "Assignments" do not both light up. */
function activeHref(groups: NavGroup[], pathname: string): string | null {
  const hrefs = groups.flatMap((g) => g.items.map((i) => i.href));
  const matches = hrefs.filter((h) => (h === "/admin" ? pathname === "/admin" : pathname === h || pathname.startsWith(`${h}/`)));
  return matches.sort((a, b) => b.length - a.length)[0] ?? null;
}

function Brand() {
  return (
    <Link href="/admin" className="flex items-center gap-2.5 rounded-store-sm outline-offset-4" aria-label={`${site.brand} administration, dashboard`}>
      <span className="relative grid size-8 place-items-center overflow-hidden rounded-store-sm bg-tb-channel text-white" aria-hidden>
        <KeyRound className="size-4" />
        <span className="header-gradient-bg absolute inset-x-0 bottom-0 h-[2px]" />
      </span>
      <span className="leading-tight">
        <span className="block text-[15px] font-bold tracking-tight text-white">
          {site.brand.slice(0, 4)}
          <span className="header-gradient-text">{site.brand.slice(4)}</span>
        </span>
        <span className="block font-mono text-[10px] uppercase tracking-[0.14em] text-on-dark-muted">Administration</span>
      </span>
    </Link>
  );
}

function NavList({ groups, active, onNavigate }: { groups: NavGroup[]; active: string | null; onNavigate?: () => void }) {
  return (
    <nav aria-label="Administration" className="flex-1 overflow-y-auto px-2 pb-4">
      {groups.map((g) => (
        <div key={g.label} className="mt-4 first:mt-1">
          <p className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-white/50">{g.label}</p>
          <ul>
            {g.items.map((i) => {
              const current = i.href === active;
              return (
                <li key={i.href}>
                  <Link
                    href={i.href}
                    prefetch={false}
                    onClick={onNavigate}
                    aria-current={current ? "page" : undefined}
                    className={cx(
                      "flex h-8 items-center rounded-store-sm border-l-2 px-2 text-[13px] transition-colors",
                      current ? "border-action bg-dark-raised font-medium text-white" : "border-transparent text-on-dark-muted hover:bg-dark-raised/60 hover:text-white",
                    )}
                  >
                    {i.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

/**
 * The persistent frame of the administration application: dark sidebar on large screens, a slide-over menu below,
 * and a top bar that always says what is switched on. Navigation shows only what the role may open.
 */
export function AdminFrame({ user, groups, environment, commerceEnabled, children }: { user: FrameUser; groups: NavGroup[]; environment: string; commerceEnabled: boolean; children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const drawerId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const active = activeHref(groups, pathname);

  // Escape closes the menu and returns focus to the button that opened it; focus moves into the menu when it opens.
  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        toggleRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  async function signOut() {
    setSigningOut(true);
    await adminCall("/api/admin/auth/logout", { method: "POST", body: {} });
    router.replace("/admin/login");
    router.refresh();
  }

  return (
    <div className="min-h-screen bg-surface-muted lg:grid lg:grid-cols-[14.5rem_minmax(0,1fr)]">
      <a href="#admin-main" className="sr-only z-[60] bg-fg px-4 py-2 text-sm text-bg focus:not-sr-only focus:absolute focus:left-4 focus:top-4">
        Skip to main content
      </a>

      <aside className="hidden bg-dark-footer lg:sticky lg:top-0 lg:flex lg:h-screen lg:flex-col">
        <div className="header-gradient-bg h-[3px]" aria-hidden />
        <div className="px-4 py-4">
          <Brand />
        </div>
        <NavList groups={groups} active={active} />
      </aside>

      {open && (
        <>
          <div className="fixed inset-0 z-40 bg-black/50 lg:hidden" aria-hidden onClick={() => setOpen(false)} />
          <aside id={drawerId} aria-label="Administration menu" className="fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col bg-dark-footer lg:hidden">
            <div className="flex items-center justify-between px-4 py-4">
              <Brand />
              <button ref={closeRef} type="button" onClick={() => setOpen(false)} className="grid size-9 place-items-center rounded-store-sm text-white hover:bg-dark-raised" aria-label="Close menu">
                <X className="size-5" aria-hidden />
              </button>
            </div>
            <NavList groups={groups} active={active} onNavigate={() => setOpen(false)} />
          </aside>
        </>
      )}

      <div className="flex min-w-0 flex-col">
        <header className="sticky top-0 z-30 flex h-12 items-center gap-3 border-b border-line bg-surface px-3 sm:px-5">
          <button ref={toggleRef} type="button" onClick={() => setOpen(true)} aria-expanded={open} aria-controls={drawerId} className="grid size-9 place-items-center rounded-store-sm text-fg hover:bg-surface-muted lg:hidden" aria-label="Open menu">
            <Menu className="size-5" aria-hidden />
          </button>
          <div className="flex min-w-0 items-center gap-1.5 text-xs sm:gap-2">
            <span className="max-w-[6rem] truncate rounded-store-sm border border-line bg-surface-muted px-1.5 py-0.5 font-mono uppercase text-fg-muted sm:max-w-none" title={environment}>{environment}</span>
            <span
              className={cx("rounded-store-sm border px-1.5 py-0.5 font-medium", commerceEnabled ? "border-warning/40 bg-warning-soft text-warning" : "border-line bg-surface-muted text-fg-muted")}
              title={commerceEnabled ? "Customers can place orders." : "Ordering is switched off: no customer can place an order."}
            >
              Commerce {commerceEnabled ? "ON" : "OFF"}
            </span>
          </div>
          {/* Below the sm breakpoint the two actions are icon-only (their names stay available to assistive technology and as tooltips),
              so the bar fits a 360 to 390px phone beside the environment and Commerce badges without clipping or wrapping. */}
          <div className="ml-auto flex shrink-0 items-center gap-2 sm:gap-3">
            <div className="hidden min-w-0 text-right leading-tight sm:block">
              <p className="truncate text-[13px] font-medium text-fg">{user.name}</p>
              <p className="truncate text-[11px] text-fg-muted">{user.role === "super_admin" ? "Super administrator" : "Administrator"}</p>
            </div>
            <Link href="/admin/account" prefetch={false} title="My account" className="inline-flex h-8 w-8 items-center justify-center gap-1.5 rounded-store-sm border border-line-strong bg-surface text-xs font-medium text-fg hover:bg-surface-muted sm:w-auto sm:px-2.5">
              <UserRound className="size-3.5" aria-hidden />
              <span className="sr-only sm:not-sr-only">My account</span>
            </Link>
            <button type="button" onClick={signOut} disabled={signingOut} title="Sign out" className="inline-flex h-8 w-8 items-center justify-center gap-1.5 rounded-store-sm border border-line-strong bg-surface text-xs font-medium text-fg hover:bg-surface-muted disabled:opacity-60 sm:w-auto sm:px-2.5">
              <LogOut className="size-3.5" aria-hidden />
              <span className="sr-only sm:not-sr-only">{signingOut ? "Signing out…" : "Sign out"}</span>
            </button>
          </div>
        </header>
        <main id="admin-main" tabIndex={-1} className="min-w-0 flex-1 px-3 py-5 sm:px-5 lg:px-6">
          {children}
        </main>
      </div>
    </div>
  );
}

"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { cx } from "@/lib/cx";
import { useAuth } from "./AuthProvider";

const TABS = [
  { href: "/account", label: "Account" },
  { href: "/account/orders", label: "Orders" },
  { href: "/account/addresses", label: "Addresses" },
  { href: "/account/support", label: "Support" },
] as const;

/**
 * Wraps the account pages. Redirecting to sign-in is a convenience; the data under it comes from API routes that
 * answer 401 to anyone without a valid session, whatever this component shows.
 */
export function AccountShell({ children }: { children: ReactNode }) {
  const { status, customer, signOut } = useAuth();
  const pathname = usePathname();
  const router = useRouter();

  useEffect(() => {
    if (status === "ready" && !customer) router.replace(`/login?next=${encodeURIComponent(pathname)}`);
  }, [status, customer, pathname, router]);

  if (status === "loading" || !customer) return <p className="py-8 text-sm text-fg-muted">Loading your account…</p>;
  return (
    <div className="pb-16">
      <nav aria-label="Account" className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-line">
        {TABS.map((t) => (
          <Link key={t.href} href={t.href} aria-current={pathname === t.href ? "page" : undefined} className={cx("-mb-px border-b-2 py-3 text-sm", pathname === t.href || (t.href !== "/account" && pathname.startsWith(`${t.href}/`)) ? "border-primary font-medium text-fg" : "border-transparent text-fg-muted hover:text-fg")}>
            {t.label}
          </Link>
        ))}
        <button type="button" onClick={() => void signOut().then(() => router.push("/"))} className="-mb-px ml-auto py-3 text-sm text-fg-muted hover:text-fg">
          Sign out
        </button>
      </nav>
      <div className="pt-6">{children}</div>
    </div>
  );
}

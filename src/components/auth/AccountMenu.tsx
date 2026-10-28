"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ChevronDown, User } from "lucide-react";
import { cx } from "@/lib/cx";
import { useAuth } from "./AuthProvider";

const control = "inline-flex h-10 items-center gap-1.5 rounded-store-sm px-2.5 text-sm text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg";

/** Header account control: "Sign in" when signed out, a small menu (Account, Orders, Addresses, Admin, Sign out) when signed in. */
export function AccountMenu() {
  const { status, customer, admin, signOut } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const [openAt, setOpenAt] = useState<string | null>(null);
  const open = openAt === pathname;
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpenAt(null);
    const onClick = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpenAt(null);
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick);
    };
  }, [open]);

  if (status === "loading") return <span className={cx(control, "opacity-0")} aria-hidden><User className="size-[1.125rem]" /> Account</span>;
  if (!customer && !admin) {
    return (
      <Link href="/login" className={control}>
        <User className="size-[1.125rem]" aria-hidden /><span className="sr-only">Sign in</span>
      </Link>
    );
  }
  const item = "block px-3 py-2 text-sm text-fg-muted hover:bg-surface-muted hover:text-fg";
  return (
    <div ref={ref} className="relative">
      <button type="button" aria-expanded={open} aria-controls="account-menu" onClick={() => setOpenAt(open ? null : pathname)} className={control}>
        <User className="size-[1.125rem]" aria-hidden /> <span className="sr-only">Account menu</span>
        <ChevronDown className="size-3.5" aria-hidden />
      </button>
      <ul id="account-menu" hidden={!open} className="absolute right-0 top-full z-40 mt-1 w-48 rounded-store border border-line bg-surface py-1 shadow-raised">
        {customer && (
          <>
            <li className="truncate px-3 py-2 text-xs text-fg-subtle">{customer.email}</li>
            <li><Link href="/account" className={item}>Account</Link></li>
            <li><Link href="/account/orders" className={item}>Orders</Link></li>
            <li><Link href="/account/addresses" className={item}>Addresses</Link></li>
          </>
        )}
        {admin && <li><Link href="/admin" className={item}>Admin</Link></li>}
        {customer && (
          <li>
            <button type="button" className={cx(item, "w-full text-left")} onClick={() => void signOut().then(() => router.push("/"))}>
              Sign out
            </button>
          </li>
        )}
      </ul>
    </div>
  );
}

/** Text links for the slim bar above the header. */
export function UtilityAccount() {
  const { status, customer } = useAuth();
  const link = "hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-tb-orange";
  if (status === "loading") return <span aria-hidden className="opacity-0">Sign in</span>;
  return customer ? (
    <Link href="/account" className={link}>My account</Link>
  ) : (
    <span className="inline-flex gap-3">
      <Link href="/login" className={link}>Sign in</Link>
      <Link href="/register" className={link}>Create account</Link>
    </span>
  );
}

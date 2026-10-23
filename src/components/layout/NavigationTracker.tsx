"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect } from "react";
import { recordNav } from "@/lib/navHistory";

/** Renders nothing. Records each in-app URL (path + query) so the Back button can be smart. */
export function NavigationTracker() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  useEffect(() => {
    recordNav(search ? `${pathname}?${search}` : pathname);
  }, [pathname, search]);
  return null;
}

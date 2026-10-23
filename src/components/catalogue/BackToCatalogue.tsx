"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSyncExternalStore } from "react";
import { ArrowLeft } from "lucide-react";
import { isCatalogueUrl, previousUrl } from "@/lib/navHistory";

const subscribe = () => () => {};
// Client-only value (sessionStorage); the server snapshot is null, so SSR renders the /products fallback.
const getFrom = () => {
  const origin = previousUrl(window.location.pathname + window.location.search);
  return isCatalogueUrl(origin) ? origin : null;
};

/**
 * "Back to catalogue". If the visitor came from the catalogue, go back through browser history so the
 * exact filters, search and sort come back with it. Otherwise (direct link, new tab, another page)
 * go to /products, so the button never does nothing. It is a real link, so it also works without
 * JavaScript, with modifier-clicks (open in new tab) and from the keyboard.
 */
export function BackToCatalogue() {
  const router = useRouter();
  const from = useSyncExternalStore(subscribe, getFrom, () => null);

  return (
    <Link
      href={from ?? "/products"}
      onClick={(e) => {
        const modified = e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0;
        if (modified) return;
        e.preventDefault();
        if (from && window.history.length > 1) router.back();
        else router.push("/products");
      }}
      className="inline-flex items-center gap-1.5 self-start rounded-store-sm py-1.5 text-sm font-medium text-fg-muted transition-colors hover:text-fg"
    >
      <ArrowLeft className="size-4" aria-hidden />
      Back to catalogue
    </Link>
  );
}

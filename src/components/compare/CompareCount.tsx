"use client";

import Link from "next/link";
import { ArrowLeftRight, X } from "lucide-react";
import { useHydrated } from "@/lib/useHydrated";
import { useCompare } from "./CompareProvider";

/** Header entry for the comparison. The count comes from the shared comparison state. */
export function CompareLink({ className }: { className?: string }) {
  const { count } = useCompare();
  return (
    <Link href="/compare" aria-label={`Compare, ${count} ${count === 1 ? "product" : "products"} selected`} className={className}>
      <ArrowLeftRight className="size-4" aria-hidden />
      <span className="hidden xl:inline">Compare</span>
      <span className="font-mono text-xs">({count})</span>
    </Link>
  );
}

/** Inline count for the mobile menu. */
export function CompareMenuCount() {
  const { count } = useCompare();
  const hydrated = useHydrated();
  return <span className="font-mono text-sm text-fg-subtle">({hydrated ? count : 0})</span>;
}

/** Unobtrusive, dismissible message (the 3-product limit). Announced politely; no modal. */
export function CompareNotice() {
  const { notice, dismissNotice } = useCompare();
  return (
    <div role="status" className="pointer-events-none fixed inset-x-0 bottom-4 z-40 flex justify-center px-4">
      {notice && (
        <p className="pointer-events-auto flex max-w-md items-start gap-3 rounded-store border border-line-strong bg-fg px-4 py-3 text-sm text-bg shadow-raised">
          <span>{notice}</span>
          <button type="button" onClick={dismissNotice} aria-label="Dismiss message" className="-mr-1 -mt-0.5 grid size-6 shrink-0 place-items-center rounded-store-sm hover:bg-bg/15 focus-visible:outline-2 focus-visible:outline-bg">
            <X className="size-4" aria-hidden />
          </button>
        </p>
      )}
    </div>
  );
}

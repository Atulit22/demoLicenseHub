"use client";

import { Button, ButtonLink } from "@/components/ui/Button";

/** Route-level error state. Shows no technical detail to the visitor. */
export default function ErrorState({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="store-container max-w-2xl py-16 sm:py-24" role="alert">
      <p className="font-mono text-xs tracking-[0.08em] text-fg-subtle">ERROR</p>
      <h1 className="mt-3 text-3xl font-semibold tracking-tight">Something went wrong</h1>
      <p className="mt-3 text-fg-muted">This page could not be displayed. You can try again or return to the catalogue.</p>
      <div className="mt-8 flex flex-wrap gap-3">
        <Button size="lg" onClick={reset}>Try again</Button>
        <ButtonLink href="/products" variant="outline" size="lg">Browse software</ButtonLink>
      </div>
    </div>
  );
}

"use client";

import { Notice } from "@/components/admin/ui";

/** Any failure while loading an admin screen. Shows no technical detail; "Try again" re-runs the page's data load. */
export default function ConsoleError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="mx-auto mt-8 max-w-xl space-y-4">
      <Notice tone="danger" title="This screen could not be loaded">
        Something went wrong on our side. Nothing was changed. Try again, and if it keeps happening check the server log.
      </Notice>
      <button type="button" onClick={reset} className="h-9 rounded-store-sm bg-fg px-4 text-sm font-medium text-bg hover:bg-fg/85">
        Try again
      </button>
    </div>
  );
}

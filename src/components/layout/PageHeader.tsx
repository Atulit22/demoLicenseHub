import type { ReactNode } from "react";

/** Page title block used on every top-level page. */
export function PageHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="border-b border-line pb-6 pt-8 sm:pt-10">
      <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h1>
      {children && <div className="mt-2 max-w-2xl text-fg-muted">{children}</div>}
    </div>
  );
}

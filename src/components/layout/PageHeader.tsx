import type { ReactNode } from "react";

/** Page title block used on every top-level page. */
export function PageHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="border-b border-line pb-8 pt-10 sm:pt-14">
      <h1 className="font-serif text-3xl font-medium tracking-tight sm:text-4xl">{title}</h1>
      {children && <div className="mt-2 max-w-2xl text-fg-muted">{children}</div>}
    </div>
  );
}

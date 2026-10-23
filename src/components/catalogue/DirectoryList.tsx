import type { ReactNode } from "react";

/** One bordered container with hairline dividers between rows, instead of a grid of separate cards. */
export function DirectoryList({ children }: { children: ReactNode[] }) {
  return (
    <ul className="grid overflow-hidden rounded-store border border-line bg-surface md:grid-cols-2 md:[&>li:nth-child(odd)]:border-r md:[&>li:nth-child(odd)]:border-line [&>li:not(:last-child)]:border-b [&>li:not(:last-child)]:border-line md:[&>li:nth-last-child(2):nth-child(odd)]:border-b-0">
      {children.map((child, i) => (
        <li key={i}>{child}</li>
      ))}
    </ul>
  );
}

import Link from "next/link";
import { Info } from "lucide-react";
import { site } from "@/lib/site";

/** Inline page-level reminder. One line of text and a link, no decoration. */
export function DemoNotice({ children }: { children?: string }) {
  return (
    <p className="flex items-start gap-2.5 rounded-store-sm border border-line bg-surface-muted px-3.5 py-2.5 text-sm text-fg-muted">
      <Info className="mt-0.5 size-4 shrink-0 text-info" aria-hidden />
      <span>
        {children ?? `${site.catalogueLabel}: prices and availability are for demonstration only and payments are disabled.`}{" "}
        <Link href="/demo-notice" className="whitespace-nowrap text-fg underline">
          Demonstration notice
        </Link>
      </span>
    </p>
  );
}

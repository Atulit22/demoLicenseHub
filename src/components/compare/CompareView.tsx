"use client";

import Link from "next/link";
import { X } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import { AddToBasketButton } from "@/components/basket/AddToBasketButton";
import { ProductVisual } from "@/components/catalogue/ProductVisual";
import { Button, ButtonLink } from "@/components/ui/Button";
import { AVAILABILITY_TEXT, AVAILABILITY_TONE, describeTerm, effectiveAvailability, formatPrice, licenceTypeLabel, regionLabel } from "@/lib/format";
import { useProductLookup } from "@/lib/useProductLookup";
import { cx } from "@/lib/cx";
import { site } from "@/lib/site";
import type { ProductView } from "@/types/catalogue";
import { useCompare } from "./CompareProvider";

const NONE = "—";

interface Row {
  label: string;
  cell(p: ProductView): ReactNode;
}

// Only rows for fields the catalogue model has. Unknown values print as "Not specified", never a default.
const ROWS: Row[] = [
  { label: "Publisher", cell: (p) => p.publisher.name },
  { label: "Category", cell: (p) => p.category.name },
  { label: "Licence type", cell: (p) => licenceTypeLabel(p.licenceType) },
  { label: "Term", cell: (p) => describeTerm(p.termMonths, p.licenceType) },
  { label: "Region", cell: (p) => regionLabel(p.region) },
  { label: "Devices", cell: (p) => (p.devices === null ? "Not specified" : p.devices === "unlimited" ? "Unlimited" : String(p.devices)) },
  { label: "Users", cell: (p) => (p.users === null ? "Not specified" : String(p.users)) },
  {
    label: "Availability",
    cell: (p) => (
      <span className={cx("inline-flex items-center gap-1.5 font-medium", AVAILABILITY_TONE[p.availability.status])}>
        <span className="size-1.5 rounded-full bg-current" aria-hidden />
        {AVAILABILITY_TEXT[p.availability.status]}
      </span>
    ),
  },
  { label: "Price (excl. VAT)", cell: (p) => <span className="font-mono tabular-nums">{formatPrice(p.priceCents)}</span> },
  { label: "VAT", cell: () => `Excl. VAT. ${site.vatNote}` },
];

/** Resolves the compared ids to catalogue products through the server lookup and renders the table. */
export function CompareView() {
  const { ready, ids, count, max, removeFromCompare, clearCompare } = useCompare();
  const { products, settled } = useProductLookup(ids);
  const compared = useMemo(() => {
    const byId = new Map(products.map((p) => [p.id, p]));
    return ids.flatMap((id) => byId.get(id) ?? []);
  }, [ids, products]);

  if (!ready || (count > 0 && !settled)) return <div className="h-96 rounded-store bg-surface-muted" aria-hidden />;

  if (count === 0) {
    return (
      <div className="rounded-store border border-dashed border-line-strong bg-surface px-6 py-12 text-center">
        <p className="font-medium">No products to compare</p>
        <p className="mx-auto mt-1 max-w-md text-sm text-fg-muted">Select up to three products from the catalogue to compare their licence options and key details.</p>
        <ButtonLink href="/products" className="mt-5">
          Browse software
        </ButtonLink>
      </div>
    );
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-fg-muted" aria-live="polite">
          {count} of {max} products selected{count < 2 ? " · add another product to compare" : ""}
        </p>
        <Button type="button" variant="outline" onClick={clearCompare}>
          Clear all
        </Button>
      </div>
      <p className="text-xs text-fg-subtle lg:hidden">Scroll the table sideways to see every product.</p>

      {/* Focusable so the sideways scroll works from the keyboard. Only this box scrolls; the page does not. */}
      <div
        role="region"
        aria-label="Product comparison table, scrolls horizontally"
        tabIndex={0}
        className="overflow-x-auto rounded-store border border-line bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      >
        <table className="w-full min-w-max border-collapse text-left text-sm">
          <caption className="sr-only">Side-by-side comparison of {compared.map((p) => p.name).join(", ")}</caption>
          <thead>
            <tr>
              <th scope="col" className="sticky left-0 z-10 w-24 min-w-24 border-b border-r border-line bg-surface-muted px-3 py-3 align-top text-xs font-medium text-fg-muted sm:w-44 sm:min-w-44 sm:px-4">
                Product
              </th>
              {compared.map((p) => (
                <th key={p.slug} scope="col" className="w-64 min-w-64 border-b border-l border-line p-4 align-top font-normal first:border-l-0">
                  <ProductVisual category={p.category.slug} className="h-24 rounded-store-sm border border-line" />
                  <div className="mt-3 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-fg-muted">{p.publisher.name}</p>
                      <p className="mt-0.5 font-semibold leading-snug">
                        <Link href={`/products/${p.slug}`} className="hover:text-primary hover:underline">
                          {p.name}
                        </Link>
                      </p>
                      <p className="mt-1 text-xs text-fg-muted">{licenceTypeLabel(p.licenceType)}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeFromCompare(p.id)}
                      aria-label={`Remove ${p.name} from comparison`}
                      className="-mr-1.5 -mt-1 grid size-8 shrink-0 place-items-center rounded-store-sm text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-primary"
                    >
                      <X className="size-4" aria-hidden />
                    </button>
                  </div>
                  <p className="mt-2 font-mono tabular-nums">
                    <span className="text-lg font-medium tracking-tight">{formatPrice(p.priceCents)}</span> {p.priceCents !== null && <span className="text-xs text-fg-subtle">excl. VAT</span>}
                  </p>
                  <AddToBasketButton productId={p.id} name={p.name} availability={effectiveAvailability(p)} className="mt-3 font-normal" />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ROWS.map((row) => (
              <tr key={row.label} className="border-b border-line last:border-b-0">
                <th scope="row" className="sticky left-0 z-10 border-r border-line bg-surface-muted px-3 py-3 text-xs sm:px-4 font-medium text-fg-muted">
                  {row.label}
                </th>
                {compared.map((p) => (
                  <td key={p.slug} className="border-l border-line px-4 py-3 first:border-l-0">
                    {row.cell(p) || NONE}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

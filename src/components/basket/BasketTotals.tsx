import { formatPrice } from "@/lib/format";
import { DEMO_VAT_LABEL } from "@/lib/vat";

/** Subtotal / demo VAT / total. Shared by the drawer and the demo checkout page. */
export function BasketTotals({ subtotalCents, vatCents, totalCents }: { subtotalCents: number; vatCents: number; totalCents: number }) {
  return (
    <dl className="space-y-1.5 text-sm">
      <div className="flex justify-between gap-4">
        <dt className="text-fg-muted">
          Subtotal <span className="text-xs text-fg-subtle">· Demo price, excl. VAT</span>
        </dt>
        <dd className="font-mono tabular-nums">{formatPrice(subtotalCents)}</dd>
      </div>
      <div className="flex justify-between gap-4">
        <dt className="text-fg-muted">{DEMO_VAT_LABEL}</dt>
        <dd className="font-mono tabular-nums">{formatPrice(vatCents)}</dd>
      </div>
      <div className="flex justify-between gap-4 border-t border-line pt-2 text-base font-semibold">
        <dt>Total</dt>
        <dd className="font-mono tabular-nums">{formatPrice(totalCents)}</dd>
      </div>
    </dl>
  );
}

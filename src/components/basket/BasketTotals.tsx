import { formatPrice } from "@/lib/format";
import { site } from "@/lib/site";

/**
 * Subtotal shared by the drawer and the checkout page. No VAT rate or total is shown: VAT depends on
 * the destination and is worked out at checkout, which is a later phase.
 */
export function BasketTotals({ subtotalCents }: { subtotalCents: number }) {
  return (
    <dl className="space-y-1.5 text-sm">
      <div className="flex justify-between gap-4 text-base font-semibold">
        <dt>
          Subtotal <span className="text-xs font-normal text-fg-subtle">· excl. VAT</span>
        </dt>
        <dd className="font-mono tabular-nums">{formatPrice(subtotalCents)}</dd>
      </div>
      <p className="text-xs text-fg-subtle">{site.vatNote}.</p>
    </dl>
  );
}

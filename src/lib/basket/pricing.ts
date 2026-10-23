import { calculateVat } from "@/lib/vat";
import { getItemCount, type BasketState } from "./store";

/** What pricing needs to know about a product; the catalogue supplies it. */
export interface PricedProduct {
  id: string;
  priceCents: number; // excluding VAT
}

export interface BasketLine<P extends PricedProduct> {
  product: P;
  quantity: number;
  lineTotalCents: number;
}

export interface BasketTotals<P extends PricedProduct> {
  lines: BasketLine<P>[];
  /** Units across valid lines. */
  itemCount: number;
  subtotalCents: number;
  vatCents: number;
  totalCents: number;
}

/**
 * Joins the stored references to catalogue products and totals them. Lines whose product is no
 * longer in the catalogue are skipped, so stale storage can never break the basket or inflate totals.
 */
export function priceBasket<P extends PricedProduct>(state: BasketState, catalogue: ReadonlyMap<string, P>): BasketTotals<P> {
  const lines: BasketLine<P>[] = [];
  for (const item of state.items) {
    const product = catalogue.get(item.productId);
    if (product) lines.push({ product, quantity: item.quantity, lineTotalCents: product.priceCents * item.quantity });
  }
  const subtotalCents = lines.reduce((sum, l) => sum + l.lineTotalCents, 0);
  const vatCents = calculateVat(subtotalCents);
  return {
    lines,
    itemCount: lines.reduce((sum, l) => sum + l.quantity, 0),
    subtotalCents,
    vatCents,
    totalCents: subtotalCents + vatCents,
  };
}

export const getSubtotal = <P extends PricedProduct>(state: BasketState, catalogue: ReadonlyMap<string, P>): number => priceBasket(state, catalogue).subtotalCents;

export { getItemCount };

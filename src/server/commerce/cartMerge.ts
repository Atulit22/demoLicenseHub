// What happens to an anonymous server cart when its holder signs in. Pure rules; the repository applies them
// inside a transaction (repositories/cartMerge.ts).
//
// The rules (documented in docs/AUTHENTICATION.md):
//   1. No anonymous cart, or an empty one                      nothing to merge; the anonymous token is retired.
//   2. The customer has no open cart                           the anonymous cart is ADOPTED whole: it becomes theirs.
//   3. Both have lines                                         MERGED into the customer's cart, line by line:
//        - a product in only one cart                           kept as is
//        - the same product in both                             quantity = the LARGER of the two (capped at 99), never the sum:
//                                                               the same basket synced from two devices must not double.
//                                                               The line keeps the price snapshot of the cart that won the
//                                                               quantity; on a tie, the newer snapshot; then the customer's.
//        - same product, different price snapshots             kept AND reported as "price_differs"
//   4. Different currencies (a cart holds one currency)        NOT merged. The anonymous cart is left untouched, still
//                                                               usable by its token, and the outcome says "currency_conflict".
//   5. After a merge every line is re-checked against today's catalogue; a line that is no longer orderable, or whose
//      price has moved, is KEPT and flagged. Nothing is dropped silently.
//   The result does not depend on the order of lines or on which request arrived first.

import { MAX_LINE_QUANTITY } from "./cart";

export interface MergeLine {
  variantId: string;
  quantity: number;
  unitPriceCents: number;
  currency: string;
  priceSnapshotAt: Date;
}

export interface LineNote {
  variantId: string;
  note: "quantity_combined" | "price_differs";
}

export function mergeLines(customerLines: readonly MergeLine[], anonymousLines: readonly MergeLine[]): { lines: MergeLine[]; notes: LineNote[] } {
  const byVariant = new Map<string, MergeLine>(customerLines.map((l) => [l.variantId, l]));
  const notes: LineNote[] = [];
  for (const anon of anonymousLines) {
    const mine = byVariant.get(anon.variantId);
    if (!mine) {
      byVariant.set(anon.variantId, anon);
      continue;
    }
    const quantity = Math.min(MAX_LINE_QUANTITY, Math.max(mine.quantity, anon.quantity));
    const anonWins = anon.quantity > mine.quantity || (anon.quantity === mine.quantity && anon.priceSnapshotAt > mine.priceSnapshotAt);
    const winner = anonWins ? anon : mine;
    byVariant.set(anon.variantId, { ...winner, quantity });
    if (anon.quantity !== mine.quantity) notes.push({ variantId: anon.variantId, note: "quantity_combined" });
    if (anon.unitPriceCents !== mine.unitPriceCents) notes.push({ variantId: anon.variantId, note: "price_differs" });
  }
  return { lines: [...byVariant.values()], notes };
}

// What the account page tells a customer about an order that holds no licence. Pure, so the wording is unit-tested.

/** Never says a licence "will appear" for an order that has ended. */
export function noLicenceText(orderStatus: string, fulfilmentStatus: string): string {
  if (orderStatus === "refunded") return "This order was refunded, so its licence is no longer available.";
  if (orderStatus === "cancelled") return "This order was cancelled. No licence was issued.";
  if (orderStatus === "failed") return "Payment for this order did not go through. No licence was issued.";
  if (fulfilmentStatus === "failed") return "We could not deliver your licence yet. We are looking into it.";
  return "Your licence will appear here once your order has been paid and processed.";
}

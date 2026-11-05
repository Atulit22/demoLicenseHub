"use client";

import { useState } from "react";
import { adminCall } from "@/lib/admin/client";
import { ConfirmAction } from "./FormKit";

/**
 * Cancels an unpaid order. The dialog says what happens and asks for a reason that goes into the audit log; the server enforces the
 * rule (unpaid, no payment in progress), the permission and the confirmation, so this is only the ask.
 */
export function OrderCancelControl({ id, orderNumber }: { id: string; orderNumber: string }) {
  const [reason, setReason] = useState("");
  return (
    <ConfirmAction
      label="Cancel order"
      title={`Cancel order ${orderNumber}?`}
      confirmLabel="Cancel order"
      request={() => adminCall(`/api/admin/orders/${id}/cancel`, { method: "POST", body: { confirm: true, reason } })}
      saved="Order cancelled and recorded in the audit log."
    >
      <p>The order has not been paid. Cancelling releases its reserved licences back to stock and cannot be undone. A paid order cannot be cancelled here; it needs a refund.</p>
      <label className="mt-3 block text-[11px] font-medium text-fg-muted">
        Reason (kept in the audit log)
        <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} className="mt-1 h-8 w-full rounded-store-sm border border-line-strong bg-surface px-2 text-[13px] text-fg" />
      </label>
    </ConfirmAction>
  );
}

/**
 * Retries fulfilment of a PAID order whose licence could not be assigned (usually: stock ran out). Safe to press repeatedly: fulfilment is
 * idempotent, never assigns a key twice, and on success emails the customer that their licence is ready. Restock first (Licences > Import).
 */
export function RetryFulfilmentControl({ orderId, orderNumber }: { orderId: string; orderNumber: string }) {
  return (
    <ConfirmAction
      label="Retry fulfilment"
      title={`Retry fulfilment of order ${orderNumber}?`}
      confirmLabel="Retry fulfilment"
      tone="primary"
      request={() => adminCall("/api/fulfilment", { method: "POST", body: { orderId } })}
      saved="Fulfilment retried. If stock was available the licence is assigned and the customer has been emailed."
    >
      <p>The customer has paid but their licence was not assigned. Make sure there is stock for this product first, then retry. If there is still not enough stock nothing changes and you can try again.</p>
    </ConfirmAction>
  );
}

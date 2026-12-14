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

export interface KeyOption { id: string; state: "held" | "available"; supplier: string | null; addedAt: string; expiresAt: string | null }
export interface ApprovalLine { id: string; label: string; quantity: number; keys: KeyOption[] }

/**
 * Approves a PAID order after staff have reviewed it, and only then assigns licence keys and tells the customer. Payment confirmation never
 * does this, and neither does this control without a selection: staff MUST tick exactly the quantity of keys for every line (the button stays
 * disabled until they have). The server re-checks everything (right product, in stock, not expired, exact count, locked in the transaction)
 * and completes nothing if any key is unsuitable. Keys are shown as inventory entries (id, supplier, date added), never as key values.
 * "Held" marks a key reserved for this line at checkout; it is a stock hold, not a choice, and is delivered only if it is ticked.
 */
export function ApproveFulfilmentControl({ orderId, orderNumber, lines }: { orderId: string; orderNumber: string; lines: ApprovalLine[] }) {
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const count = (l: ApprovalLine) => (picked[l.id] ?? []).length;
  const complete = lines.length > 0 && lines.every((l) => count(l) === l.quantity);
  const toggle = (l: ApprovalLine, keyId: string) =>
    setPicked((p) => {
      const cur = p[l.id] ?? [];
      return { ...p, [l.id]: cur.includes(keyId) ? cur.filter((k) => k !== keyId) : [...cur, keyId] };
    });
  return (
    <ConfirmAction
      label="Select keys and approve"
      title={`Select the licence key and approve order ${orderNumber}`}
      confirmLabel="Approve and deliver"
      tone="primary"
      disabled={!complete}
      request={() => adminCall("/api/fulfilment", { method: "POST", body: { orderId, keys: Object.fromEntries(lines.map((l) => [l.id, picked[l.id] ?? []])) } })}
      saved="Order approved. The selected keys are assigned to the customer, who has been emailed that their licence is ready."
    >
      <p>You have reviewed this order. Choose the licence key for every line. Approving assigns exactly the keys you tick, marks the order fulfilled and emails the customer. The key values are never emailed.</p>
      {lines.map((l) => (
        <fieldset key={l.id} className="mt-3 rounded-store-sm border border-line p-2">
          <legend className="px-1 text-[11px] font-medium text-fg-muted">{l.label}: select {l.quantity} ({count(l)} selected)</legend>
          {l.keys.length === 0 && <p className="text-xs text-danger">No key is available for this product. Import stock first (Licences &gt; Import).</p>}
          <ul className="max-h-48 space-y-1 overflow-auto">
            {l.keys.map((k) => (
              <li key={k.id}>
                <label className="flex items-center gap-2 text-[12px]">
                  <input type="checkbox" checked={(picked[l.id] ?? []).includes(k.id)} onChange={() => toggle(l, k.id)} />
                  <span className="font-mono">…{k.id.slice(-8)}</span>
                  <span className="text-fg-muted">{k.supplier ?? "no supplier"} · added {k.addedAt.slice(0, 10)}{k.expiresAt ? ` · expires ${k.expiresAt.slice(0, 10)}` : ""}</span>
                  {k.state === "held" && <span className="rounded bg-surface-muted px-1 text-[10px]">held for this order</span>}
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
      ))}
    </ConfirmAction>
  );
}

export interface ManualFulfilmentState {
  note: string | null;
  activationRequired: boolean | null;
  fulfilled: boolean;
  fulfilledAt: string | null;
  fulfilledBy: string | null;
  canStart: boolean;
}

/**
 * MANUAL FULFILMENT (no stored keys). The team gets the licence from their supplier, EMAILS IT TO THE CUSTOMER themselves, then records that here.
 * Nothing on this panel sends, shows or stores a licence key, and the order is never fulfilled by payment alone: "Mark as fulfilled" needs the
 * delivery tick AND an explicit answer to "was activation required?". The note is internal (never shown to the customer) and must not hold a key.
 */
export function ManualFulfilmentPanel({ orderId, orderNumber, customerEmail, state }: { orderId: string; orderNumber: string; customerEmail: string; state: ManualFulfilmentState }) {
  const [note, setNote] = useState(state.note ?? "");
  const [activation, setActivation] = useState<"" | "yes" | "no">(state.activationRequired === null ? "" : state.activationRequired ? "yes" : "no");
  const [delivered, setDelivered] = useState(false);
  const body = (action: "note" | "processing" | "fulfil") => ({ action, note: note.trim() || null, activationRequired: activation === "" ? null : activation === "yes", ...(action === "fulfil" ? { confirm: true } : {}) });
  const field = "mt-1 w-full rounded-store-sm border border-line-strong bg-surface px-2 py-1.5 text-[13px] text-fg";
  return (
    <div className="space-y-3">
      {state.fulfilled ? (
        <p className="text-sm">Fulfilled{state.fulfilledAt ? ` on ${state.fulfilledAt.replace("T", " ").slice(0, 16)} UTC` : ""}{state.fulfilledBy ? ` by ${state.fulfilledBy}` : ""}. Activation was {state.activationRequired === null ? "not recorded" : state.activationRequired ? "required" : "not required"}.</p>
      ) : (
        <p className="text-sm text-fg-muted">Get the licence, email it to <strong className="text-fg">{customerEmail}</strong> yourself, then mark the order fulfilled. Payment alone never fulfils an order.</p>
      )}
      <label className="block text-[11px] font-medium text-fg-muted">
        Internal fulfilment note (staff only; never put a licence key here)
        <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} rows={3} className={field} disabled={state.fulfilled} />
      </label>
      <label className="block text-[11px] font-medium text-fg-muted">
        Was activation required for this product?
        <select value={activation} onChange={(e) => setActivation(e.target.value as "" | "yes" | "no")} className={field} disabled={state.fulfilled}>
          <option value="">Not recorded yet</option>
          <option value="yes">Yes, activation was required</option>
          <option value="no">No activation needed</option>
        </select>
      </label>
      {!state.fulfilled && (
        <div className="flex flex-wrap items-start gap-2">
          <ConfirmAction label="Save note" title={`Save the note on order ${orderNumber}`} confirmLabel="Save note" tone="primary" request={() => adminCall(`/api/admin/orders/${orderId}/manual-fulfilment`, { method: "POST", body: body("note") })} saved="Note saved.">
            <p>Saves the internal note and the activation answer. The order status does not change.</p>
          </ConfirmAction>
          {state.canStart && (
            <ConfirmAction label="Start processing" title={`Start processing order ${orderNumber}`} confirmLabel="Start processing" tone="primary" request={() => adminCall(`/api/admin/orders/${orderId}/manual-fulfilment`, { method: "POST", body: body("processing") })} saved="Order marked as processing.">
              <p>Marks the order as being worked on. Nothing is sent to the customer.</p>
            </ConfirmAction>
          )}
          <ConfirmAction label="Mark as fulfilled" title={`Mark order ${orderNumber} as fulfilled`} confirmLabel="Mark as fulfilled" tone="primary" disabled={!delivered || activation === ""} request={() => adminCall(`/api/admin/orders/${orderId}/manual-fulfilment`, { method: "POST", body: body("fulfil") })} saved="Order marked as fulfilled and recorded in the audit log.">
            <p>Only do this after you have emailed the licence to the customer. It records who delivered it and when, and cannot be undone here.</p>
            <label className="mt-3 flex items-start gap-2 text-[12px]"><input type="checkbox" checked={delivered} onChange={(e) => setDelivered(e.target.checked)} className="mt-0.5" /> I have sent the licence to {customerEmail}.</label>
            {activation === "" && <p className="mt-2 text-xs text-danger">Choose whether activation was required (above) first.</p>}
          </ConfirmAction>
        </div>
      )}
    </div>
  );
}

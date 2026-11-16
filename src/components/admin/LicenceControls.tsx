"use client";

import { useState } from "react";
import { adminCall } from "@/lib/admin/client";
import { ConfirmAction } from "./FormKit";

/**
 * Takes one untouched key out of circulation. The dialog explains what it does and asks for a reason that goes into the
 * audit history; the server enforces both the rule (only an available key) and the permission, so this is only the ask.
 */
export function LicenceDisableControl({ id, product }: { id: string; product: string }) {
  const [reason, setReason] = useState("");
  return (
    <ConfirmAction
      label="Disable key"
      title="Disable this licence key?"
      confirmLabel="Disable key"
      request={() => adminCall(`/api/admin/licences/${id}/disable`, { method: "POST", body: { confirm: true, reason } })}
      saved="Key disabled and recorded in the audit log."
    >
      <p>This key for <strong className="text-fg">{product}</strong> is marked invalid. It can never be reserved or sold, and this cannot be undone from the admin.</p>
      <label className="mt-3 block text-[11px] font-medium text-fg-muted">
        Reason (kept in the audit log; never type the key itself)
        <input
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          maxLength={200}
          className="mt-1 h-8 w-full rounded-store-sm border border-line-strong bg-surface px-2 text-[13px] text-fg"
        />
      </label>
    </ConfirmAction>
  );
}

/**
 * Records, corrects or removes the supplier-confirmed expiry of one key (rule D-10). The server validates the timestamp and requires the supplier's
 * reference and a reason; nothing here extends an expiry by itself.
 */
export function LicenceExpiryControl({ id, current, currentRef }: { id: string; current: string | null; currentRef: string | null }) {
  const [expiresAt, setExpiresAt] = useState(current ?? "");
  const [ref, setRef] = useState(currentRef ?? "");
  const [reason, setReason] = useState("");
  const field = "mt-1 h-8 w-full rounded-store-sm border border-line-strong bg-surface px-2 text-[13px] text-fg";
  return (
    <ConfirmAction
      label={current ? "Correct expiry" : "Record expiry"}
      title="Record the supplier-confirmed expiry"
      confirmLabel="Save expiry"
      tone="primary"
      request={() => adminCall(`/api/admin/licences/${id}/expiry`, { method: "POST", body: { confirm: true, expiresAt: expiresAt.trim() === "" ? null : expiresAt.trim(), ...(expiresAt.trim() === "" ? {} : { ref }), reason } })}
      saved="Expiry saved and recorded in the audit log."
    >
      <p>Enter the moment the supplier confirmed this licence ends, as a UTC timestamp. Leave it empty to remove the recorded expiry. A key past its expiry is never sold and is shown to its owner as expired.</p>
      <label className="mt-3 block text-[11px] font-medium text-fg-muted">
        Expires at (UTC, for example 2027-03-01T00:00:00Z)
        <input value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} maxLength={40} spellCheck={false} className={field} />
      </label>
      <label className="mt-3 block text-[11px] font-medium text-fg-muted">
        Supplier confirmation reference (invoice, order or email)
        <input value={ref} onChange={(e) => setRef(e.target.value)} maxLength={200} className={field} />
      </label>
      <label className="mt-3 block text-[11px] font-medium text-fg-muted">
        Reason (kept in the audit log; never type the key itself)
        <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} className={field} />
      </label>
    </ConfirmAction>
  );
}

/**
 * Takes every unsold key of an import batch out of circulation (a supplier recall, leaked or wrong keys). Reserved and sold keys are left
 * alone and reported; the server enforces the rule and the permission and records one audit row with the counts.
 */
export function BatchWithdrawControl({ id, available, reserved, sold }: { id: string; available: number; reserved: number; sold: number }) {
  const [reason, setReason] = useState("");
  return (
    <ConfirmAction
      label="Withdraw unsold keys"
      title="Withdraw this batch's unsold keys?"
      confirmLabel={`Withdraw ${available} key${available === 1 ? "" : "s"}`}
      request={() => adminCall(`/api/admin/licence-batches/${id}/withdraw`, { method: "POST", body: { confirm: true, reason } })}
      saved="Unsold keys withdrawn and recorded in the audit log."
    >
      <p>
        The <strong className="text-fg">{available}</strong> available key{available === 1 ? "" : "s"} of this batch {available === 1 ? "is" : "are"} marked invalid: never reserved or sold again, and this cannot be undone from the admin. Stock figures change at once.
      </p>
      {reserved > 0 && <p className="mt-2">{reserved} key{reserved === 1 ? " is" : "s are"} held for an order in progress and will NOT be withdrawn. Run this again once those orders are paid or their hold lapses.</p>}
      {sold > 0 && <p className="mt-2">{sold} key{sold === 1 ? " is" : "s are"} already with customers and will NOT be touched. If those keys are bad, deal with them through licence reports, replacement or refunds.</p>}
      <label className="mt-3 block text-[11px] font-medium text-fg-muted">
        Reason (kept in the audit log; never type a key)
        <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} className="mt-1 h-8 w-full rounded-store-sm border border-line-strong bg-surface px-2 text-[13px] text-fg" />
      </label>
    </ConfirmAction>
  );
}

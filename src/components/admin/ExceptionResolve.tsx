"use client";

import { useState } from "react";
import { adminCall } from "@/lib/admin/client";
import { ConfirmAction } from "./FormKit";

/** Closes an exception once a person has dealt with it. The reason goes into the audit log; the server checks the permission. */
export function ExceptionResolveControl({ id, summary }: { id: string; summary: string }) {
  const [reason, setReason] = useState("");
  return (
    <ConfirmAction
      label="Resolve"
      title="Mark this as resolved?"
      confirmLabel="Resolve"
      tone="primary"
      request={() => adminCall(`/api/admin/exceptions/${id}/resolve`, { method: "POST", body: { confirm: true, reason } })}
      saved="Exception resolved and recorded in the audit log."
    >
      <p>{summary}</p>
      <p className="mt-2">Only resolve it once the problem has actually been dealt with (for example a refund confirmed, or the licence assigned). This does not fix anything by itself.</p>
      <label className="mt-3 block text-[11px] font-medium text-fg-muted">
        What was done (kept in the audit log)
        <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} className="mt-1 h-8 w-full rounded-store-sm border border-line-strong bg-surface px-2 text-[13px] text-fg" />
      </label>
    </ConfirmAction>
  );
}

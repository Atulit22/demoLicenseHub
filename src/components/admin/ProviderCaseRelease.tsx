"use client";

import { useState } from "react";
import { adminCall } from "@/lib/admin/client";
import { ConfirmAction } from "./FormKit";

/** Resolves a provider case and ends its refund hold. The server checks the permission; the reason goes into the audit log. */
export function ProviderCaseReleaseControl({ id, holds, providerStatus }: { id: string; holds: boolean; providerStatus: string }) {
  const [reason, setReason] = useState("");
  return (
    <ConfirmAction
      label={holds ? "Release hold" : "Resolve"}
      title={holds ? "Release the refund hold and resolve this case?" : "Resolve this case?"}
      confirmLabel={holds ? "Release hold" : "Resolve"}
      tone="primary"
      request={() => adminCall(`/api/admin/provider-cases/${id}/release`, { method: "POST", body: { confirm: true, reason } })}
      saved="Case resolved and recorded in the audit log."
    >
      <p>The provider currently reports this as &quot;{providerStatus}&quot;.</p>
      <p className="mt-2">
        {holds ? "Releasing lets refunds for this payment be requested and sent again. " : ""}
        This changes no order, licence or refund record. Before you continue, compare this payment&apos;s refunds and disputes at the provider with the order&apos;s refund ledger.
        If the provider&apos;s status changes later, the case reopens and the hold returns.
      </p>
      <label className="mt-3 block text-[11px] font-medium text-fg-muted">
        What you checked and decided (kept in the audit log)
        <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} className="mt-1 h-8 w-full rounded-store-sm border border-line-strong bg-surface px-2 text-[13px] text-fg" />
      </label>
    </ConfirmAction>
  );
}

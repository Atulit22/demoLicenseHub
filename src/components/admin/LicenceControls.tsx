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

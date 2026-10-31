"use client";

import { useState } from "react";
import { adminCall } from "@/lib/admin/client";
import { ConfirmAction } from "./FormKit";

/**
 * Undoes an import by deleting the products it created. The server allows it only while every one of them is still an
 * untouched draft and nothing depends on it, and says exactly what blocks it otherwise; this is only the confirmation.
 */
export function ProductImportRollback({ id, count }: { id: string; count: number }) {
  const [reason, setReason] = useState("");
  return (
    <ConfirmAction
      label="Roll back this import"
      title="Roll back this import?"
      confirmLabel="Delete the products"
      request={() => adminCall(`/api/admin/product-imports/${id}/rollback`, { method: "POST", body: { confirm: true, reason } })}
      saved="Import rolled back and recorded in the audit log."
    >
      <p>This <strong className="text-fg">deletes the {count} product{count === 1 ? "" : "s"}</strong> this import created, with their prices. It only works while every one is still an untouched draft with nothing depending on it, and it cannot be undone. The import record stays, marked as rolled back.</p>
      <label className="mt-3 block text-[11px] font-medium text-fg-muted">
        Reason (kept in the audit log)
        <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} className="mt-1 h-8 w-full rounded-store-sm border border-line-strong bg-surface px-2 text-[13px] text-fg" />
      </label>
    </ConfirmAction>
  );
}

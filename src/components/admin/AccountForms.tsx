"use client";

import { useState } from "react";
import { call, ConfirmAction, ConfirmDialog, QuietButton, SaveMessage, useSaver } from "./FormKit";

/** Suspend or reinstate a customer account. Suspending ends their sessions; nothing is deleted. */
export function CustomerStatusControl({ customerId, status, email }: { customerId: string; status: "active" | "suspended" | "deleted"; email: string }) {
  if (status === "deleted") return <p className="text-[13px] text-fg-muted">This account was deleted and cannot be changed.</p>;
  if (status === "suspended") {
    return (
      <ConfirmAction
        label="Reinstate account"
        tone="primary"
        title="Reinstate this account?"
        confirmLabel="Reinstate"
        request={() => call(`/api/admin/customers/${customerId}`, { method: "PATCH", body: { status: "active" } })}
        saved="Account reinstated."
      >
        <p><strong className="text-fg">{email}</strong> will be able to sign in again.</p>
      </ConfirmAction>
    );
  }
  return (
    <ConfirmAction
      label="Suspend account"
      title="Suspend this account?"
      confirmLabel="Suspend"
      request={() => call(`/api/admin/customers/${customerId}`, { method: "PATCH", body: { status: "suspended" } })}
      saved="Account suspended."
    >
      <p><strong className="text-fg">{email}</strong> is signed out everywhere and cannot sign in until reinstated. Their orders and data are untouched.</p>
    </ConfirmAction>
  );
}

/**
 * Role and status of ANOTHER administrator. The form is not offered for your own row, and the server refuses a
 * self-change, a demotion of the last super administrator and any caller without the admins:manage permission.
 */
export function AdminUserControls({ adminId, email, role, status }: { adminId: string; email: string; role: "admin" | "super_admin"; status: "active" | "disabled" }) {
  const { state, run, busy } = useSaver();
  const [pending, setPending] = useState<{ role?: "admin" | "super_admin"; status?: "active" | "disabled" } | null>(null);

  async function apply() {
    if (!pending) return;
    await run(() => call(`/api/admin/admin-users/${adminId}`, { method: "PATCH", body: pending }), { saved: "Saved." });
    setPending(null);
  }
  const nextRole = role === "admin" ? "super_admin" : "admin";
  const nextStatus = status === "active" ? "disabled" : "active";
  return (
    <div className="flex flex-col items-start gap-2">
      <div className="flex flex-wrap gap-2">
        <QuietButton onClick={() => setPending({ role: nextRole })} aria-label={`Make ${email} ${nextRole === "super_admin" ? "a super administrator" : "an administrator"}`}>
          {nextRole === "super_admin" ? "Make super admin" : "Make admin"}
        </QuietButton>
        <QuietButton onClick={() => setPending({ status: nextStatus })} aria-label={`${nextStatus === "disabled" ? "Disable" : "Enable"} ${email}`}>
          {nextStatus === "disabled" ? "Disable" : "Enable"}
        </QuietButton>
      </div>
      <ConfirmDialog
        open={pending !== null}
        title={pending?.role ? "Change this administrator’s role?" : pending?.status === "disabled" ? "Disable this administrator?" : "Enable this administrator?"}
        confirmLabel="Confirm"
        tone={pending?.role === "super_admin" ? "danger" : "primary"}
        busy={busy}
        onConfirm={apply}
        onCancel={() => setPending(null)}
      >
        <p>
          <strong className="text-fg">{email}</strong>
          {pending?.role ? ` will become ${pending.role === "super_admin" ? "a super administrator, with every permission" : "an administrator, without pricing, supplier, configuration and admin-management rights"}.` : pending?.status === "disabled" ? " will be signed out and unable to sign in." : " will be able to sign in again."} Their current sessions end either way, and the change is recorded in the audit log.
        </p>
      </ConfirmDialog>
      <SaveMessage state={state} />
    </div>
  );
}


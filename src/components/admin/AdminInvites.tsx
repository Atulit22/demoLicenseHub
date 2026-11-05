"use client";

import { useRef, useState, type FormEvent } from "react";
import { Notice } from "./ui";
import { call, ConfirmAction, ConfirmDialog, QuietButton, SaveMessage, SelectInput, SubmitButton, TextInput, useSaver } from "./FormKit";

interface Invited {
  delivery: "email" | "manual";
  inviteUrl?: string;
  email: string;
}

/**
 * Invite a new administrator. The role is chosen here and fixed on the invitation; the invitee only sets a password. When the server has
 * no email provider the link is NOT sent: it is shown once so it can be handed over through a channel you trust. It is stored only as a
 * hash and can be withdrawn below.
 */
export function InviteAdmin() {
  const { state, run, busy } = useSaver();
  const [done, setDone] = useState<Invited | null>(null);
  const [copied, setCopied] = useState(false);
  const [role, setRole] = useState<"admin" | "super_admin">("admin");
  const ref = useRef<HTMLFormElement>(null);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setDone(null);
    setCopied(false);
    const email = String(f.get("email") ?? "");
    const ok = await run(() => call<{ delivery: "email" | "manual"; inviteUrl?: string }>("/api/admin/invitations", { method: "POST", body: { email, name: f.get("name"), role } }), {
      saved: "Invitation created.",
      onSaved: (d) => setDone({ delivery: d.delivery, inviteUrl: d.inviteUrl, email }),
    });
    if (ok) ref.current?.reset();
  }

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="space-y-3">
      <form ref={ref} onSubmit={submit} noValidate aria-label="Invite an administrator" className="grid gap-3 sm:grid-cols-[1fr_1fr_12rem_auto] sm:items-end">
        <TextInput label="Email address" name="email" type="email" autoComplete="off" required />
        <TextInput label="Name" name="name" autoComplete="off" required maxLength={100} />
        <SelectInput label="Role" value={role} onChange={(e) => setRole(e.target.value === "super_admin" ? "super_admin" : "admin")} options={[{ value: "admin", label: "Administrator" }, { value: "super_admin", label: "Super administrator" }]} />
        <SubmitButton busy={busy}>Invite</SubmitButton>
      </form>
      {role === "super_admin" && <Notice tone="warning">A super administrator holds every permission, including managing administrators, pricing, suppliers and the audit log. Invite one only if that is intended.</Notice>}
      <SaveMessage state={state} />
      {done?.delivery === "email" && <Notice tone="success">The invitation was emailed to {done.email}. The link works once and expires in 3 days.</Notice>}
      {done?.delivery === "manual" && done.inviteUrl && (
        <Notice tone="warning" title="No email was sent: hand this link over yourself">
          <p>No email provider is configured on this server (or sending failed), so nothing was delivered. Give <strong>{done.email}</strong> this one-time link through a channel you trust. It is shown only now, works once and expires in 3 days. Anyone holding it can create this account.</p>
          <p className="mt-2 break-all rounded-store-sm border border-line bg-surface px-2 py-1.5 font-mono text-xs" data-testid="invite-link">{done.inviteUrl}</p>
          <div className="mt-2"><QuietButton onClick={() => copy(done.inviteUrl!)}>{copied ? "Copied" : "Copy link"}</QuietButton></div>
        </Notice>
      )}
    </div>
  );
}

export function RevokeInvite({ id, email }: { id: string; email: string }) {
  return (
    <ConfirmAction label="Withdraw" title="Withdraw this invitation?" confirmLabel="Withdraw" request={() => call(`/api/admin/invitations/${id}`, { method: "DELETE" })} saved="Invitation withdrawn.">
      <p>The link sent to <strong className="text-fg">{email}</strong> stops working at once.</p>
    </ConfirmAction>
  );
}

/** For an administrator who lost their phone AND their recovery codes. Removes their two-step setup and signs them out; they enrol again at their next sign-in. */
export function ResetMfaControl({ adminId, email }: { adminId: string; email: string }) {
  const { state, run, busy } = useSaver();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  async function confirm() {
    const ok = await run(() => call(`/api/admin/admin-users/${adminId}/reset-mfa`, { method: "POST", body: { confirm: true, reason } }), { saved: "Two-step verification reset." });
    if (ok) {
      setOpen(false);
      setReason("");
    }
  }
  return (
    <div className="flex flex-col items-start gap-2">
      <QuietButton onClick={() => setOpen(true)} aria-label={`Reset two-step verification for ${email}`}>Reset two-step</QuietButton>
      <ConfirmDialog open={open} title="Reset two-step verification?" confirmLabel="Reset" busy={busy} onConfirm={confirm} onCancel={() => setOpen(false)}>
        <p><strong className="text-fg">{email}</strong> loses their authenticator setup and recovery codes and is signed out everywhere. Do this only after confirming it really is them. They enrol again at their next sign-in. The reason is kept in the audit log.</p>
        <div className="mt-3">
          <TextInput label="Reason (3 to 200 characters)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />
        </div>
      </ConfirmDialog>
      <SaveMessage state={state} />
    </div>
  );
}

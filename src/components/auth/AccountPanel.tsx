"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { api, errorText } from "@/lib/auth/client";
import { useAuth } from "./AuthProvider";
import { Errors, Field, Notice, PASSWORD_HINT, PasswordField } from "./fields";

export function AccountPanel() {
  const { customer, refresh } = useAuth();
  const [profileMsg, setProfileMsg] = useState<{ kind: "success" | "error"; text: string[] } | null>(null);
  const [pwMsg, setPwMsg] = useState<{ kind: "success" | "error"; text: string[] } | null>(null);
  const [verifyMsg, setVerifyMsg] = useState<string | null>(null);
  if (!customer) return null;

  async function saveProfile(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const res = await api("/api/customer", { method: "PATCH", body: { name: f.get("name"), phone: f.get("phone") || null } });
    if (res.ok) {
      setProfileMsg({ kind: "success", text: ["Saved."] });
      await refresh();
    } else setProfileMsg({ kind: "error", text: errorText(res.error, res.status) });
  }

  async function changePassword(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const res = await api("/api/customer/password", { method: "POST", body: { currentPassword: f.get("current"), newPassword: f.get("next") } });
    if (res.ok) {
      form.reset();
      setPwMsg({ kind: "success", text: ["Password changed. You have been signed out on other devices."] });
    } else setPwMsg({ kind: "error", text: errorText(res.error, res.status) });
  }

  async function resend() {
    const res = await api("/api/auth/resend-verification", { method: "POST", body: {} });
    setVerifyMsg(res.ok ? "If a message was needed, it has been sent." : errorText(res.error, res.status)[0]);
  }

  return (
    <div className="grid gap-10 lg:grid-cols-2">
      <section aria-labelledby="profile-h" className="space-y-4">
        <h2 id="profile-h" className="text-lg font-semibold">Profile</h2>
        <dl className="text-sm">
          <dt className="text-fg-muted">Email address</dt>
          <dd className="font-medium">{customer.email}</dd>
          <dt className="mt-2 text-fg-muted">Verification</dt>
          <dd>
            {customer.emailVerified ? (
              <span className="font-medium text-trust">Verified</span>
            ) : (
              <span>
                <span className="font-medium text-warning">Not verified.</span>{" "}
                <button type="button" onClick={() => void resend()} className="text-primary hover:underline">
                  Send a verification link
                </button>
              </span>
            )}
            {verifyMsg && <span role="status" className="ml-2 text-fg-muted">{verifyMsg}</span>}
          </dd>
        </dl>
        <form onSubmit={saveProfile} noValidate className="space-y-4" aria-label="Edit profile">
          {profileMsg && (profileMsg.kind === "error" ? <Errors messages={profileMsg.text} /> : <Notice kind="success">{profileMsg.text[0]}</Notice>)}
          <Field label="Full name" name="name" autoComplete="name" defaultValue={customer.name ?? ""} required maxLength={100} />
          <Field label="Phone (optional)" name="phone" type="tel" autoComplete="tel" defaultValue={customer.phone ?? ""} />
          <Button type="submit">Save profile</Button>
        </form>
      </section>
      <section aria-labelledby="pw-h" className="space-y-4">
        <h2 id="pw-h" className="text-lg font-semibold">Change password</h2>
        <form onSubmit={changePassword} noValidate className="space-y-4" aria-label="Change password">
          {pwMsg && (pwMsg.kind === "error" ? <Errors messages={pwMsg.text} /> : <Notice kind="success">{pwMsg.text[0]}</Notice>)}
          <PasswordField label="Current password" name="current" autoComplete="current-password" required />
          <PasswordField label="New password" name="next" autoComplete="new-password" required minLength={12} maxLength={128} hint={PASSWORD_HINT} />
          <Button type="submit">Change password</Button>
        </form>
      </section>
      <section aria-labelledby="data-h" className="space-y-3">
        <h2 id="data-h" className="text-lg font-semibold">Your data</h2>
        <p className="text-sm text-fg-muted">
          Download what we hold about your account as a file: profile, addresses, orders, payments, invoices, support requests and sign-in sessions. Licence keys are not in the file; show each one from its order.
        </p>
        <a href="/api/customer/export" download className="inline-flex h-10 items-center rounded-store-sm border border-line-strong px-4 text-sm font-medium hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-offset-2">
          Download my data
        </a>
      </section>
    </div>
  );
}

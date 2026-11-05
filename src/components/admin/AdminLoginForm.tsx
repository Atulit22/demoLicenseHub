"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { Eye, EyeOff } from "lucide-react";
import { api, errorText } from "@/lib/auth/client";

const input = "h-10 w-full rounded-store-sm border border-line-strong bg-surface px-3 text-sm text-fg placeholder:text-fg-subtle aria-[invalid=true]:border-danger";

type Step = { kind: "password" } | { kind: "code"; challenge: string };

/**
 * Administrator sign-in. Its own door: it posts to /api/admin/auth/login, which sets the administrator cookie
 * (HttpOnly, SameSite=Strict). Customer credentials do not work here, and there is no way to register.
 *
 * When the account has two-step verification on, the password alone signs nobody in: the server answers with a one-time challenge
 * and this form asks for the authenticator code (or a recovery code) and posts it to /api/admin/auth/mfa. The challenge lives only in
 * this component's memory. `next` has already been checked by the server page to be a same-site path.
 */
export function AdminLoginForm({ next }: { next: string }) {
  const [step, setStep] = useState<Step>({ kind: "password" });
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState(false);
  const [useRecovery, setUseRecovery] = useState(false);

  async function submitPassword(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setErrors([]);
    const res = await api<{ mfaRequired?: boolean; challenge?: string }>("/api/admin/auth/login", { method: "POST", body: { email: form.get("email"), password: form.get("password") } });
    if (!res.ok) {
      setErrors(errorText(res.error, res.status));
      setBusy(false);
      return;
    }
    if (res.data.mfaRequired && res.data.challenge) {
      setStep({ kind: "code", challenge: res.data.challenge });
      setBusy(false);
      return;
    }
    // A full navigation, so the server renders the console with the new cookie.
    window.location.assign(next);
  }

  async function submitCode(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (step.kind !== "code") return;
    const form = new FormData(e.currentTarget);
    const value = String(form.get("code") ?? "");
    setBusy(true);
    setErrors([]);
    const res = await api<{ recoveryCodeUsed?: boolean }>("/api/admin/auth/mfa", { method: "POST", body: { challenge: step.challenge, ...(useRecovery ? { recoveryCode: value } : { code: value }) } });
    if (!res.ok) {
      setErrors(errorText(res.error, res.status));
      if (res.error.code === "invalid_challenge" || res.status === 429) setStep({ kind: "password" }); // expired, used up or limited: start again
      setBusy(false);
      return;
    }
    // A recovery code was spent: take the person to their account page, where the number left and "make new codes" are shown.
    window.location.assign(res.data.recoveryCodeUsed ? "/admin/account" : next);
  }

  const alert =
    errors.length > 0 ? (
      <div role="alert" className="rounded-store-sm border border-danger/40 bg-danger-soft px-3 py-2 text-[13px] text-fg">
        {errors.map((m) => (
          <p key={m}>{m}</p>
        ))}
      </div>
    ) : null;

  if (step.kind === "code") {
    return (
      <form onSubmit={submitCode} noValidate className="space-y-4" aria-label="Two-step verification">
        <p className="text-[13px] text-fg-muted">{useRecovery ? "Enter one of your recovery codes. Each works once." : "Open your authenticator app and enter the 6-digit code for LicenseHub."}</p>
        {alert}
        <div>
          <label htmlFor="admin-code" className="mb-1 block text-[13px] font-medium">{useRecovery ? "Recovery code" : "Authentication code"}</label>
          <input
            key={useRecovery ? "recovery" : "totp"}
            id="admin-code"
            name="code"
            type="text"
            inputMode={useRecovery ? "text" : "numeric"}
            autoComplete="one-time-code"
            required
            autoFocus
            spellCheck={false}
            maxLength={useRecovery ? 40 : 7}
            className={`${input} font-mono tracking-widest`}
            aria-invalid={errors.length > 0 || undefined}
          />
        </div>
        <button type="submit" disabled={busy} className="h-10 w-full rounded-store-sm bg-action text-sm font-semibold text-on-action hover:bg-action-hover disabled:cursor-not-allowed disabled:opacity-60">
          {busy ? "Checking…" : "Verify and sign in"}
        </button>
        <div className="flex items-center justify-between text-[13px]">
          <button type="button" onClick={() => { setUseRecovery((v) => !v); setErrors([]); }} className="text-primary hover:underline">
            {useRecovery ? "Use my authenticator app" : "Use a recovery code instead"}
          </button>
          <button type="button" onClick={() => { setStep({ kind: "password" }); setErrors([]); setUseRecovery(false); }} className="text-fg-muted hover:underline">
            Start again
          </button>
        </div>
      </form>
    );
  }

  return (
    <form onSubmit={submitPassword} noValidate className="space-y-4" aria-label="Administrator sign in">
      {alert}
      <div>
        <label htmlFor="admin-email" className="mb-1 block text-[13px] font-medium">Email address</label>
        <input id="admin-email" name="email" type="email" autoComplete="username" required autoFocus spellCheck={false} className={input} aria-invalid={errors.length > 0 || undefined} />
      </div>
      <div>
        <label htmlFor="admin-password" className="mb-1 block text-[13px] font-medium">Password</label>
        <div className="relative">
          <input id="admin-password" name="password" type={shown ? "text" : "password"} autoComplete="current-password" required className={`${input} pr-10`} aria-invalid={errors.length > 0 || undefined} />
          <button type="button" onClick={() => setShown((s) => !s)} aria-pressed={shown} aria-label={shown ? "Hide password" : "Show password"} className="absolute inset-y-0 right-0 grid w-10 place-items-center text-fg-muted hover:text-fg">
            {shown ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
          </button>
        </div>
      </div>
      <button type="submit" disabled={busy} className="h-10 w-full rounded-store-sm bg-action text-sm font-semibold text-on-action hover:bg-action-hover disabled:cursor-not-allowed disabled:opacity-60">
        {busy ? "Signing in…" : "Sign in"}
      </button>
      <p className="text-center text-[13px]">
        <Link href="/admin/forgot-password" className="text-primary underline hover:no-underline">Forgot your password?</Link>
      </p>
    </form>
  );
}

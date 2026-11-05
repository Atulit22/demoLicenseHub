"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Eye, EyeOff } from "lucide-react";
import { api, errorText } from "@/lib/auth/client";

// The three public administrator pages that are not sign-in: ask for a reset link, choose a new password from it, and accept an
// invitation. They post to /api/admin/auth/*. The one-time token travels in the URL FRAGMENT (#token=...), which no server ever
// receives, so it cannot appear in logs, proxies or a Referer header; it is moved into memory and removed from the address bar at once.

const input = "h-10 w-full rounded-store-sm border border-line-strong bg-surface px-3 text-sm text-fg placeholder:text-fg-subtle aria-[invalid=true]:border-danger";
const button = "h-10 w-full rounded-store-sm bg-action text-sm font-semibold text-on-action hover:bg-action-hover disabled:cursor-not-allowed disabled:opacity-60";

function Alert({ messages }: { messages: string[] }) {
  if (messages.length === 0) return null;
  return (
    <div role="alert" className="rounded-store-sm border border-danger/40 bg-danger-soft px-3 py-2 text-[13px] text-fg">
      {messages.map((m) => <p key={m}>{m}</p>)}
    </div>
  );
}

function Note({ tone, children }: { tone: "success" | "error"; children: ReactNode }) {
  return (
    <div role={tone === "error" ? "alert" : "status"} className={tone === "error" ? "rounded-store-sm border border-danger/40 bg-danger-soft px-3 py-2 text-[13px] text-fg" : "rounded-store-sm border border-success/30 bg-success-soft px-3 py-2 text-[13px] text-fg"}>
      {children}
    </div>
  );
}

function PasswordInput({ id, name, label, hint, autoFocus }: { id: string; name: string; label: string; hint?: string; autoFocus?: boolean }) {
  const [shown, setShown] = useState(false);
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-[13px] font-medium">{label}</label>
      <div className="relative">
        <input id={id} name={name} type={shown ? "text" : "password"} autoComplete="new-password" required minLength={12} maxLength={128} autoFocus={autoFocus} className={`${input} pr-10`} aria-describedby={hint ? `${id}-hint` : undefined} />
        <button type="button" onClick={() => setShown((s) => !s)} aria-pressed={shown} aria-label={shown ? "Hide password" : "Show password"} className="absolute inset-y-0 right-0 grid w-10 place-items-center text-fg-muted hover:text-fg">
          {shown ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
        </button>
      </div>
      {hint && <p id={`${id}-hint`} className="mt-1 text-[11px] text-fg-muted">{hint}</p>}
    </div>
  );
}

const HINT = "At least 12 characters. A few random words make a strong passphrase.";

/** Asks for a reset link. The answer is the same for every address, so this page cannot be used to find out who is an administrator. */
export function AdminForgotPasswordForm() {
  const [errors, setErrors] = useState<string[]>([]);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setErrors([]);
    const res = await api("/api/admin/auth/forgot-password", { method: "POST", body: { email: form.get("email") } });
    setBusy(false);
    if (res.ok) setSent(true);
    else setErrors(errorText(res.error, res.status));
  }

  if (sent) {
    return (
      <div className="space-y-4">
        <Note tone="success">If that address belongs to an administrator, a reset link has been sent to it. The link works once and expires in 30 minutes.</Note>
        <Link href="/admin/login" className="text-[13px] font-medium text-primary hover:underline">Back to sign in</Link>
      </div>
    );
  }
  return (
    <form onSubmit={submit} noValidate className="space-y-4" aria-label="Request a password reset link">
      <Alert messages={errors} />
      <div>
        <label htmlFor="forgot-email" className="mb-1 block text-[13px] font-medium">Email address</label>
        <input id="forgot-email" name="email" type="email" autoComplete="username" required autoFocus spellCheck={false} className={input} />
      </div>
      <button type="submit" disabled={busy} className={button}>{busy ? "Sending…" : "Send reset link"}</button>
      <p className="text-center text-[13px]"><Link href="/admin/login" className="text-primary underline hover:no-underline">Back to sign in</Link></p>
    </form>
  );
}

/** Reads the one-time token from the URL fragment, then removes it from the address bar. */
function useFragmentToken(): string | null | undefined {
  const [token, setToken] = useState<string | null | undefined>(undefined);
  // Kept in a ref because React Strict Mode (next dev) runs this effect twice: the first run removes the fragment from the address
  // bar, so the second run would otherwise find nothing and throw the token away.
  const found = useRef<string | null>(null);
  useEffect(() => {
    const t = new URLSearchParams(window.location.hash.slice(1)).get("token");
    if (t) found.current = t;
    if (window.location.hash) window.history.replaceState(null, "", window.location.pathname);
    setToken(found.current);
  }, []);
  return token;
}

function useTokenPasswordForm(endpoint: string) {
  const token = useFragmentToken();
  const [errors, setErrors] = useState<string[]>([]);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    if (form.get("password") !== form.get("confirm")) {
      setErrors(["The two passwords do not match."]);
      return;
    }
    setBusy(true);
    setErrors([]);
    const res = await api(endpoint, { method: "POST", body: { token, password: form.get("password") } });
    setBusy(false);
    if (res.ok) setDone(true);
    else setErrors(errorText(res.error, res.status));
  }
  return { token, errors, done, busy, submit };
}

/** Choose a new password from an emailed link. Ends every administrator session; two-step verification stays on. */
export function AdminResetPasswordForm() {
  const { token, errors, done, busy, submit } = useTokenPasswordForm("/api/admin/auth/reset-password");
  if (token === undefined) return null;
  if (done) {
    return (
      <div className="space-y-4">
        <Note tone="success">Your password has been changed and every session was signed out. Sign in with the new password.</Note>
        <Link href="/admin/login" className="text-[13px] font-medium text-primary hover:underline">Go to sign in</Link>
      </div>
    );
  }
  if (!token) {
    return (
      <div className="space-y-4">
        <Note tone="error">This page needs the link from your reset email. Request a new one if it has expired.</Note>
        <Link href="/admin/forgot-password" className="text-[13px] font-medium text-primary hover:underline">Request a reset link</Link>
      </div>
    );
  }
  return (
    <form onSubmit={submit} noValidate className="space-y-4" aria-label="Choose a new password">
      <Alert messages={errors} />
      <PasswordInput id="reset-password" name="password" label="New password" hint={HINT} autoFocus />
      <PasswordInput id="reset-confirm" name="confirm" label="Repeat new password" />
      <button type="submit" disabled={busy} className={button}>{busy ? "Saving…" : "Change password"}</button>
    </form>
  );
}

/** The invitee chooses their own password. Their role was fixed by the person who invited them; nothing here can change it. */
export function AdminAcceptInviteForm() {
  const { token, errors, done, busy, submit } = useTokenPasswordForm("/api/admin/auth/accept-invite");
  if (token === undefined) return null;
  if (done) {
    return (
      <div className="space-y-4">
        <Note tone="success">Your administrator account is ready. Sign in with the email address you were invited at and the password you just chose.</Note>
        <Link href="/admin/login" className="text-[13px] font-medium text-primary hover:underline">Go to sign in</Link>
      </div>
    );
  }
  if (!token) {
    return <Note tone="error">This page needs the invitation link you were sent. If it has expired, ask a super administrator to invite you again.</Note>;
  }
  return (
    <form onSubmit={submit} noValidate className="space-y-4" aria-label="Accept your invitation">
      <Alert messages={errors} />
      <PasswordInput id="invite-password" name="password" label="Choose a password" hint={HINT} autoFocus />
      <PasswordInput id="invite-confirm" name="confirm" label="Repeat password" />
      <button type="submit" disabled={busy} className={button}>{busy ? "Creating…" : "Create my account"}</button>
    </form>
  );
}

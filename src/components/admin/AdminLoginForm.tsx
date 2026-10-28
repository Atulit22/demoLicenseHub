"use client";

import { useState, type FormEvent } from "react";
import { Eye, EyeOff } from "lucide-react";
import { api, errorText } from "@/lib/auth/client";

const input = "h-10 w-full rounded-store-sm border border-line-strong bg-surface px-3 text-sm text-fg placeholder:text-fg-subtle aria-[invalid=true]:border-danger";

/**
 * Administrator sign-in. Its own door: it posts to /api/admin/auth/login, which sets the administrator cookie
 * (HttpOnly, SameSite=Strict). Customer credentials do not work here, and there is no way to register.
 * `next` has already been checked by the server page to be a same-site path.
 */
export function AdminLoginForm({ next }: { next: string }) {
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setErrors([]);
    const res = await api("/api/admin/auth/login", { method: "POST", body: { email: form.get("email"), password: form.get("password") } });
    if (!res.ok) {
      setErrors(errorText(res.error, res.status));
      setBusy(false);
      return;
    }
    // A full navigation, so the server renders the console with the new cookie.
    window.location.assign(next);
  }

  return (
    <form onSubmit={submit} noValidate className="space-y-4" aria-label="Administrator sign in">
      {errors.length > 0 && (
        <div role="alert" className="rounded-store-sm border border-danger/40 bg-danger-soft px-3 py-2 text-[13px] text-fg">
          {errors.map((m) => (
            <p key={m}>{m}</p>
          ))}
        </div>
      )}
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
    </form>
  );
}

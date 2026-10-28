"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { api, errorText } from "@/lib/auth/client";
import { useAuth } from "./AuthProvider";
import { Errors, Notice, PASSWORD_HINT, PasswordField } from "./fields";

/**
 * The reset link carries its one-time token in the URL fragment (/reset-password#token=...). A fragment is never
 * sent to any server, so it cannot appear in server logs, proxies or a Referer header. It is moved into memory and
 * removed from the address bar as soon as the page loads.
 */
export function ResetPasswordForm() {
  const { refresh } = useAuth();
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [errors, setErrors] = useState<string[]>([]);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const t = new URLSearchParams(window.location.hash.slice(1)).get("token");
    window.history.replaceState(null, "", window.location.pathname);
    setToken(t); // eslint-disable-line react-hooks/set-state-in-effect -- reads the URL fragment, which only exists in the browser
  }, []);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    if (form.get("password") !== form.get("confirm")) {
      setErrors(["The two passwords do not match."]);
      return;
    }
    setBusy(true);
    setErrors([]);
    const res = await api("/api/auth/reset-password", { method: "POST", body: { token, password: form.get("password") } });
    setBusy(false);
    if (res.ok) {
      setDone(true);
      void refresh();
    } else {
      setErrors(errorText(res.error, res.status));
    }
  }

  if (token === undefined) return null;
  if (done) {
    return (
      <div className="space-y-4">
        <Notice kind="success">Your password has been changed and you have been signed out everywhere. Sign in with the new password.</Notice>
        <Link href="/login" className="text-sm font-medium text-primary hover:underline">
          Go to sign in
        </Link>
      </div>
    );
  }
  if (!token) {
    return (
      <div className="space-y-4">
        <Notice kind="error">This page needs the link from your reset email. Request a new one if it has expired.</Notice>
        <Link href="/forgot-password" className="text-sm font-medium text-primary hover:underline">
          Request a reset link
        </Link>
      </div>
    );
  }
  return (
    <form onSubmit={submit} noValidate className="space-y-4" aria-label="Choose a new password">
      {errors.length > 0 && <Errors messages={errors} />}
      <PasswordField label="New password" name="password" autoComplete="new-password" required minLength={12} maxLength={128} autoFocus hint={PASSWORD_HINT} />
      <PasswordField label="Repeat new password" name="confirm" autoComplete="new-password" required />
      <Button type="submit" size="lg" disabled={busy} className="w-full">
        {busy ? "Saving…" : "Change password"}
      </Button>
    </form>
  );
}

"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { api, errorText } from "@/lib/auth/client";
import { Errors, Field, Notice } from "./fields";

export function ForgotPasswordForm() {
  const [errors, setErrors] = useState<string[]>([]);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setErrors([]);
    const res = await api("/api/auth/forgot-password", { method: "POST", body: { email: new FormData(e.currentTarget).get("email") } });
    setBusy(false);
    if (res.ok) setSent(true);
    else setErrors(errorText(res.error, res.status));
  }

  if (sent) {
    return (
      <div className="space-y-4">
        <Notice kind="success">If an account exists for that address, we have sent a link to reset the password. It expires in one hour.</Notice>
        <Link href="/login" className="text-sm text-primary underline underline-offset-2 hover:no-underline">
          Back to sign in
        </Link>
      </div>
    );
  }
  return (
    <form onSubmit={submit} noValidate className="space-y-4" aria-label="Reset your password">
      {errors.length > 0 && <Errors messages={errors} />}
      <Field label="Email address" name="email" type="email" autoComplete="email" required autoFocus spellCheck={false} hint="We will email a reset link to this address if it belongs to an account." />
      <Button type="submit" size="lg" disabled={busy} className="w-full">
        {busy ? "Sending…" : "Send reset link"}
      </Button>
      <Link href="/login" className="block text-sm text-primary underline underline-offset-2 hover:no-underline">
        Back to sign in
      </Link>
    </form>
  );
}

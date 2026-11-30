"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { clearCartToken, getCartToken } from "@/lib/basket/serverCart";
import { api, errorText } from "@/lib/auth/client";
import { useAuth } from "./AuthProvider";
import { Errors, Field, PASSWORD_HINT, PasswordField } from "./fields";

export function RegisterForm() {
  const router = useRouter();
  const { refresh } = useAuth();
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setErrors([]);
    const cartToken = getCartToken();
    const res = await api("/api/auth/register", { method: "POST", body: { name: form.get("name"), email: form.get("email"), password: form.get("password"), website: form.get("website") ?? "" }, headers: cartToken ? { "x-cart-token": cartToken } : undefined });
    if (res.ok) clearCartToken();
    if (!res.ok) {
      setErrors(errorText(res.error, res.status));
      setBusy(false);
      return;
    }
    await refresh();
    router.push("/account");
  }

  return (
    <form onSubmit={submit} noValidate className="space-y-4" aria-label="Create an account">
      {errors.length > 0 && <Errors messages={errors} />}
      <Field label="Full name" name="name" autoComplete="name" required autoFocus maxLength={100} />
      <Field label="Email address" name="email" type="email" autoComplete="email" required spellCheck={false} />
      <PasswordField label="Password" name="password" autoComplete="new-password" required minLength={12} maxLength={128} hint={PASSWORD_HINT} />
      {/* Honeypot (audit S3): hidden from people and assistive technology, tempting to form-filling bots. The server refuses a request that fills it. */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
        <label>
          Leave this field empty
          <input type="text" name="website" tabIndex={-1} autoComplete="off" defaultValue="" />
        </label>
      </div>
      <Button type="submit" size="lg" disabled={busy} className="w-full">
        {busy ? "Creating account…" : "Create account"}
      </Button>
      <p className="text-xs text-fg-muted">
        By creating an account you agree to the{" "}
        <Link href="/terms" className="text-primary underline underline-offset-2 hover:no-underline">
          Terms of Sale
        </Link>{" "}
        and confirm you have read the{" "}
        <Link href="/privacy" className="text-primary underline underline-offset-2 hover:no-underline">
          Privacy notice
        </Link>
        .
      </p>
      <p className="text-sm text-fg-muted">
        Already registered?{" "}
        <Link href="/login" className="text-primary underline underline-offset-2 hover:no-underline">
          Sign in
        </Link>
      </p>
    </form>
  );
}

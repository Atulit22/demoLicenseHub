"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { api, errorText, safeNext } from "@/lib/auth/client";
import { clearCartToken, getCartToken } from "@/lib/basket/serverCart";
import { useAuth } from "./AuthProvider";
import { Errors, Field, PasswordField } from "./fields";

/** Customer sign-in. Administrators sign in at /admin/login (components/admin/AdminLoginForm). */
export function LoginForm() {
  const router = useRouter();
  const { refresh } = useAuth();
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setErrors([]);
    const cartToken = getCartToken(); // an anonymous basket is merged into the account's cart by the server
    const res = await api("/api/auth/login", { method: "POST", body: { email: form.get("email"), password: form.get("password") }, headers: cartToken ? { "x-cart-token": cartToken } : undefined });
    if (res.ok) clearCartToken(); // the token's cart now belongs to the account
    if (!res.ok) {
      setErrors(errorText(res.error, res.status));
      setBusy(false);
      return;
    }
    await refresh();
    router.push(safeNext(new URLSearchParams(window.location.search).get("next"), "/account"));
  }

  return (
    <form onSubmit={submit} noValidate className="space-y-4" aria-label="Sign in">
      {errors.length > 0 && <Errors messages={errors} />}
      <Field label="Email address" name="email" type="email" autoComplete="email" required autoFocus spellCheck={false} />
      <PasswordField label="Password" name="password" autoComplete="current-password" required />
      <Button type="submit" size="lg" disabled={busy} className="w-full">
        {busy ? "Signing in…" : "Sign in"}
      </Button>
      <p className="flex flex-wrap justify-between gap-2 text-sm">
        <Link href="/forgot-password" className="text-primary underline underline-offset-2 hover:no-underline">
          Forgot your password?
        </Link>
        <span className="text-fg-muted">
          New here?{" "}
          <Link href="/register" className="text-primary underline underline-offset-2 hover:no-underline">
            Create an account
          </Link>
        </span>
      </p>
    </form>
  );
}

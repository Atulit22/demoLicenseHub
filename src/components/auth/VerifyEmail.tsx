"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/lib/auth/client";
import { useAuth } from "./AuthProvider";
import { Notice } from "./fields";

/** Reads the one-time token from the URL fragment (/verify-email#token=...), strips it, and spends it once. */
export function VerifyEmail() {
  const { refresh } = useAuth();
  const [state, setState] = useState<"working" | "verified" | "invalid" | "missing">("working");

  useEffect(() => {
    const token = new URLSearchParams(window.location.hash.slice(1)).get("token");
    window.history.replaceState(null, "", window.location.pathname);
    if (!token) {
      setState("missing"); // eslint-disable-line react-hooks/set-state-in-effect -- reads the URL fragment, which only exists in the browser
      return;
    }
    let cancelled = false;
    void api("/api/auth/verify-email", { method: "POST", body: { token } }).then((res) => {
      if (cancelled) return;
      setState(res.ok ? "verified" : "invalid");
      if (res.ok) void refresh();
    });
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  return (
    <div className="space-y-4" aria-live="polite">
      {state === "working" && <p className="text-sm text-fg-muted">Checking your link…</p>}
      {state === "verified" && <Notice kind="success">Your email address is verified.</Notice>}
      {state === "invalid" && <Notice kind="error">This link is invalid or has expired. Sign in and ask for a new one from your account page.</Notice>}
      {state === "missing" && <Notice kind="error">This page needs the link from your verification email.</Notice>}
      {state !== "working" && (
        <Link href="/account" className="text-sm font-medium text-primary hover:underline">
          Go to your account
        </Link>
      )}
    </div>
  );
}

"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, type AdminProfile, type CustomerProfile } from "@/lib/auth/client";

/**
 * Who is signed in, as the server reports it (GET /api/auth/session). This is for showing the right links and
 * pages only: the server re-checks the session on every API call, so nothing here grants access.
 */
interface AuthState {
  /** "loading" until the first answer arrives; pages must not claim "signed out" before then. */
  status: "loading" | "ready";
  customer: CustomerProfile | null;
  admin: AdminProfile | null;
  refresh(): Promise<void>;
  signOut(): Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ status: "loading" | "ready"; customer: CustomerProfile | null; admin: AdminProfile | null }>({ status: "loading", customer: null, admin: null });

  const refresh = useCallback(async () => {
    const res = await api<{ customer: CustomerProfile | null; admin: AdminProfile | null }>("/api/auth/session");
    setState({ status: "ready", customer: res.ok ? res.data.customer : null, admin: res.ok ? res.data.admin : null });
  }, []);

  useEffect(() => {
    let live = true;
    void api<{ customer: CustomerProfile | null; admin: AdminProfile | null }>("/api/auth/session").then((res) => {
      if (live) setState({ status: "ready", customer: res.ok ? res.data.customer : null, admin: res.ok ? res.data.admin : null });
    });
    return () => {
      live = false;
    };
  }, []);

  const signOut = useCallback(async () => {
    await api("/api/auth/logout", { method: "POST", body: {} });
    await refresh();
  }, [refresh]);

  const value = useMemo<AuthState>(() => ({ ...state, refresh, signOut }), [state, refresh, signOut]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}

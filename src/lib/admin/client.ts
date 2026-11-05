// Browser-side access to /api/admin. The session is an HttpOnly cookie the browser attaches itself; this file never
// sees a token. It only sends the request and reports the server's answer: the server decides who may do what.

import { api, errorText } from "@/lib/auth/client";

export type AdminResult<T> = { ok: true; data: T } | { ok: false; status: number; messages: string[] };

/** Calls an admin endpoint and unwraps `{ data }`. A 401 means the session has ended: the page reloads and the server sends the browser to sign-in. */
export async function adminCall<T = unknown>(path: string, init: { method?: "GET" | "POST" | "PATCH" | "DELETE"; body?: unknown; headers?: Record<string, string> } = {}): Promise<AdminResult<T>> {
  const res = await api<{ data: T }>(path, init);
  if (res.ok) return { ok: true, data: res.data.data };
  // The session has ended (idle timeout, sign-out elsewhere, role change): reloading lets the server send the browser to sign-in.
  if (res.status === 401 && typeof window !== "undefined") window.location.reload();
  return { ok: false, status: res.status, messages: errorText(res.error, res.status) };
}

// Browser-side access to the account API. The session lives in an HttpOnly cookie that JavaScript cannot read,
// so this file never handles a token: it sends same-origin requests and the browser attaches the cookie.
// Nothing here decides who may do what; the server answers 401 / 403 and the UI shows the result.

export interface ApiError {
  code: string;
  message?: string;
  details?: string[];
}
export type ApiResult<T> = { ok: true; status: number; data: T } | { ok: false; status: number; error: ApiError };

export async function api<T = Record<string, unknown>>(path: string, init: { method?: "GET" | "POST" | "PATCH" | "DELETE"; body?: unknown; headers?: Record<string, string> } = {}): Promise<ApiResult<T>> {
  const method = init.method ?? "GET";
  try {
    const res = await fetch(path, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      headers: method === "GET" ? undefined : { "content-type": "application/json", ...init.headers },
      body: method === "GET" || method === "DELETE" ? undefined : JSON.stringify(init.body ?? {}),
    });
    const json = (await res.json().catch(() => null)) as (T & { error?: ApiError }) | null;
    if (res.ok && json) return { ok: true, status: res.status, data: json };
    return { ok: false, status: res.status, error: json?.error ?? { code: "unexpected_response" } };
  } catch {
    return { ok: false, status: 0, error: { code: "network_error" } };
  }
}

export interface CustomerProfile {
  email: string;
  name: string | null;
  phone: string | null;
  countryCode: string | null;
  emailVerified: boolean;
  createdAt: string;
}
export interface AdminProfile {
  email: string;
  name: string;
  role: "admin" | "super_admin";
  permissions: string[];
}
export interface SavedAddress {
  id: string;
  kind: "billing" | "shipping";
  isDefault: boolean;
  name: string;
  company: string | null;
  line1: string;
  line2: string | null;
  city: string;
  region: string | null;
  postalCode: string | null;
  countryCode: string;
  vatId: string | null;
}

const MESSAGES: Record<string, string> = {
  invalid_credentials: "Email or password is incorrect.",
  origin_not_allowed: "This request was blocked because it did not come from this site. Reload the page and try again.",
  network_error: "Could not reach the server. Check your connection and try again.",
  commerce_disabled: "Ordering is not open yet.",
  authentication_required: "Sign in to continue.",
  forbidden: "You do not have access to this.",
  wrong_password: "The current password is incorrect.",
};

/** Plain-language text for an error. Server messages are already free of internals; unknown codes get a safe default. */
export function errorText(error: ApiError, status = 0): string[] {
  if (error.details?.length) return error.details;
  return [error.message ?? MESSAGES[error.code] ?? (status >= 500 ? "Something went wrong on our side. Try again in a moment." : "That did not work. Check the details and try again.")];
}

/** Only same-site paths are accepted as a post-sign-in destination, so a crafted link cannot send people elsewhere. */
export function safeNext(raw: string | null | undefined, fallback: string): string {
  return raw && /^\/(?![/\\])[\w\-.~!$&'()*+,;=:@/%?#]*$/.test(raw) ? raw : fallback;
}

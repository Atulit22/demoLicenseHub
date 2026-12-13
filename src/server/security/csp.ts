// Content-Security-Policy, REPORT-ONLY (roadmap T4). Browsers enforce nothing yet: they only report what the policy would have blocked to
// /api/csp-report, so the policy can be tuned on staging before it is switched to enforcing (a separate, deliberate change).
//
// Why this baseline and not a nonce policy: Next.js inlines its bootstrap and RSC payload scripts. A per-request nonce would make every page
// dynamic and give up the prerendered shell (Cache Components). This baseline still blocks the main injection routes once enforced: no
// plugins (object-src), no <base> hijack, no framing, forms post only to this origin, scripts and connections only from this origin. Its
// known weakness is 'unsafe-inline' for scripts, which is what a nonce or hash policy would remove later.
//
// No external origin is needed on the site in general: fonts are self-hosted (next/font), Stripe Checkout is a full-page redirect (not an
// embedded script or frame). Product images may come from authorised external hosts, so img-src allows https:.
// The ONE exception is the checkout page when PayPal is offered: PayPal's JavaScript SDK must load from PayPal (it may not be self-hosted)
// and renders its buttons and window in PayPal frames. Those origins are allowed on /checkout only (checkoutCspHeaderValue), never site-wide.

/** The origins PayPal's JavaScript SDK loads scripts, frames and API calls from. Checkout page only. Verify against the reports on staging. */
export const PAYPAL_SDK_ORIGINS = ["https://www.paypal.com", "https://*.paypal.com", "https://*.paypalobjects.com"];

/** The policy as directive -> sources. `dev` adds what the development server's hot reload needs (eval, websocket). */
export function cspDirectives(o: { dev: boolean; reportUri?: string; paypal?: boolean }): Record<string, string[]> {
  const pp = o.paypal ? PAYPAL_SDK_ORIGINS : [];
  const d: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": ["'self'", "'unsafe-inline'", ...(o.dev ? ["'unsafe-eval'"] : []), ...pp],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:", "https:"],
    "font-src": ["'self'", "data:"],
    "connect-src": ["'self'", ...(o.dev ? ["ws:", "wss:"] : []), ...pp],
    ...(o.paypal ? { "frame-src": pp } : {}),
    "worker-src": ["'self'", "blob:"],
    "manifest-src": ["'self'"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "frame-ancestors": ["'none'"],
    "form-action": ["'self'"],
  };
  if (o.reportUri) {
    d["report-uri"] = [o.reportUri];
    d["report-to"] = ["csp"];
  }
  return d;
}

export const CSP_REPORT_PATH = "/api/csp-report";

export function cspHeaderValue(o: { dev: boolean; paypal?: boolean }): string {
  return Object.entries(cspDirectives({ dev: o.dev, reportUri: CSP_REPORT_PATH, paypal: o.paypal }))
    .map(([k, v]) => `${k} ${v.join(" ")}`)
    .join("; ");
}

/** Reporting API endpoint group named in `report-to` (newer browsers use it instead of report-uri). Same-origin path. */
export const REPORTING_ENDPOINTS = `csp="${CSP_REPORT_PATH}"`;

// ---------- reports ----------

export interface CspViolation {
  directive: string;
  /** "inline", "eval", "data", "blob", or the blocked resource's ORIGIN only (never its path or query). */
  blocked: string;
  /** Path of the page only: no query, no fragment (they can carry one-time tokens). */
  page: string;
  /** Origin + path of the script file that caused it, if any; no query. */
  source: string | null;
  line: number | null;
  disposition: string;
}

const clip = (v: unknown, n: number): string => (typeof v === "string" ? v.replace(/[^\x20-\x7e]/g, "").slice(0, n) : "");

function originOnly(v: unknown): string {
  const s = clip(v, 500);
  if (!s) return "";
  if (["inline", "eval", "data", "blob", "self", "wasm-eval", "trusted-types-policy", "trusted-types-sink"].includes(s)) return s;
  try {
    const u = new URL(s);
    return u.protocol === "data:" || u.protocol === "blob:" ? u.protocol.slice(0, -1) : u.origin;
  } catch {
    return s.split(/[?#]/)[0].slice(0, 60);
  }
}

function pathOnly(v: unknown): string {
  const s = clip(v, 500);
  try {
    return new URL(s).pathname.slice(0, 200);
  } catch {
    return s.split(/[?#]/)[0].slice(0, 200);
  }
}

function fileOnly(v: unknown): string | null {
  const s = clip(v, 500);
  if (!s) return null;
  try {
    const u = new URL(s);
    return `${u.origin}${u.pathname}`.slice(0, 200);
  } catch {
    return s.split(/[?#]/)[0].slice(0, 200);
  }
}

/**
 * Turns one report body (the legacy `{"csp-report": {...}}` of report-uri, or the Reporting API's array of `{type:"csp-violation", body}`)
 * into sanitised violations. Anything else yields nothing. At most 20 per body.
 */
export function parseCspReports(raw: unknown): CspViolation[] {
  const bodies: Record<string, unknown>[] = [];
  if (raw && typeof raw === "object" && !Array.isArray(raw) && "csp-report" in raw) {
    const r = (raw as Record<string, unknown>)["csp-report"];
    if (r && typeof r === "object") bodies.push(r as Record<string, unknown>);
  } else if (Array.isArray(raw)) {
    for (const item of raw.slice(0, 20)) {
      if (item && typeof item === "object" && (item as Record<string, unknown>).type === "csp-violation") {
        const b = (item as Record<string, unknown>).body;
        if (b && typeof b === "object") bodies.push(b as Record<string, unknown>);
      }
    }
  }
  return bodies.slice(0, 20).map((b) => {
    const line = b["line-number"] ?? b.lineNumber;
    return {
      directive: clip(b["effective-directive"] ?? b.effectiveDirective ?? b["violated-directive"], 60).split(" ")[0],
      blocked: originOnly(b["blocked-uri"] ?? b.blockedURL),
      page: pathOnly(b["document-uri"] ?? b.documentURL),
      source: fileOnly(b["source-file"] ?? b.sourceFile),
      line: typeof line === "number" && Number.isSafeInteger(line) ? line : null,
      disposition: clip(b.disposition, 20) || "report",
    };
  });
}

/**
 * Per-instance cap on logged reports, so a page (or an attacker) cannot flood the logs. No database: nothing is stored, so there is
 * nothing to fill. Reports over the cap are dropped and counted.
 */
export function createReportBudget(perMinute: number, now: () => number = Date.now) {
  let windowStart = now();
  let used = 0;
  let dropped = 0;
  return {
    take(n: number): { allowed: number; droppedSoFar: number } {
      const t = now();
      if (t - windowStart >= 60_000) {
        windowStart = t;
        used = 0;
      }
      const allowed = Math.max(0, Math.min(n, perMinute - used));
      used += allowed;
      dropped += n - allowed;
      return { allowed, droppedSoFar: dropped };
    },
  };
}

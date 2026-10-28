// Builds list URLs for the admin screens (filters, sort, page) without ever echoing unknown or empty parameters.

export type Params = Record<string, string | string[] | undefined>;

/** `?a=1&b=2` from the defined, non-empty values of `base`, with `patch` applied on top (undefined/empty removes a key). */
export function queryString(base: Params, patch: Record<string, string | number | undefined> = {}): string {
  const out = new URLSearchParams();
  const merged: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(base)) merged[k] = Array.isArray(v) ? v[0] : v;
  for (const [k, v] of Object.entries(patch)) merged[k] = v === undefined ? undefined : String(v);
  for (const [k, v] of Object.entries(merged)) if (v !== undefined && v !== "") out.set(k, v);
  const s = out.toString();
  return s ? `?${s}` : "";
}

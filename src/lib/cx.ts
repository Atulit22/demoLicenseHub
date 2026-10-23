/** Minimal class joiner; avoids a dependency for what the app needs. */
export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

// Minimal structured logger for server-side persistence events. One JSON line per event. Anything whose
// key looks like a secret is replaced before it can reach a log sink, so a careless field cannot leak
// a password, token, licence key or encryption key. Not a logging framework: swap the sink for one later.

export type LogLevel = "info" | "warn" | "error";
export type LogSink = (line: string) => void;

const SECRET_KEY = /pass(word)?|secret|token|authorization|cookie|ciphertext|licen[cs]e_?key|plaintext|encryption|api_?key|card|cvv|signature|totp|challenge|recovery_?code/i;

let sink: LogSink = (line) => console.error(line);
export function setLogSink(next: LogSink): () => void {
  const previous = sink;
  sink = next;
  return () => {
    sink = previous;
  };
}

export function redact(value: unknown, depth = 0): unknown {
  if (value === null || typeof value !== "object") return value;
  if (depth > 4) return "[truncated]";
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => redact(v, depth + 1));
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, SECRET_KEY.test(k) ? "[redacted]" : redact(v, depth + 1)]));
}

export function log(level: LogLevel, event: string, fields: Record<string, unknown> = {}): void {
  sink(JSON.stringify({ level, event, at: new Date().toISOString(), ...(redact(fields) as object) }));
}

/** Removes connection strings, URLs and `password=...`-style fragments from a message. */
export function scrub(message: string): string {
  return message
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s'"]+/gi, "[url]")
    .replace(/\b[\w-]*(password|pwd|secret|token|key)\s*[=:]\s*\S+/gi, "[redacted]");
}

/** An error reduced to what is safe to log: its name and message, never SQL, stack traces or query parameters from Prisma. */
export function errorFields(e: unknown): Record<string, unknown> {
  if (e instanceof Error) {
    const code = (e as { code?: unknown }).code;
    // Prisma messages can embed SQL and values: keep only the first line and the code.
    return { error: e.name, code: typeof code === "string" ? code : undefined, message: scrub(e.message.split("\n")[0] ?? "").slice(0, 200) };
  }
  return { error: "non-error thrown" };
}

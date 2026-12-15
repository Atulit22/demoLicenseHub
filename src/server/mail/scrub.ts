// Mail-provider error text is stored on the outbox row and logged. It must never carry a credential: an SMTP connection URL
// (smtps://user:password@host), an "AUTH PLAIN/LOGIN <base64>" exchange, or a Bearer/API token can show up in a library's message.
// Pure; used by the sender job and by repositories/emailOutbox.ts.

export function scrubMailError(text: string): string {
  return text
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s/@]*@[^\s]*/gi, "<url-redacted>")
    .replace(/\b(AUTH\s+(?:PLAIN|LOGIN|XOAUTH2|CRAM-MD5))\s+[A-Za-z0-9+/=_-]{6,}/gi, "$1 <redacted>")
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 <redacted>")
    .replace(/\b(password|passwd|pass|token|secret|api[_-]?key)\s*[=:]\s*\S+/gi, "$1=<redacted>");
}

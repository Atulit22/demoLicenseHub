// The outbound mail boundary for the transactional outbox (src/server/jobs/sendEmails.ts). Separate from auth/email.ts, which carries
// the token emails (verification, reset, invitation) and is a later migration onto the same provider. Nothing here talks to a real mail
// provider: a provider adapter implements `MailTransport` and is registered in `defaultMailTransport`.
//
//   production / default   `unconfiguredTransport`: delivers nothing. The sender job leaves messages pending (they are NOT marked
//                          failed), so they go out once a provider is configured.
//   `next dev` only        `devMailTransport`: keeps messages in memory, readable at /api/dev/outbox. DEVELOPMENT ONLY.
//   tests                  `MemoryMailTransport`, injected explicitly.

import { createSmtpTransport, smtpConfig } from "./smtp";

export interface OutgoingMail {
  /** The outbox row id. A provider that supports idempotency keys should pass it, so a resend after a crash is not delivered twice. */
  messageKey: string;
  to: string;
  subject: string;
  text: string;
  html: string | null;
}

export interface MailTransport {
  /** false = nothing is delivered (no provider configured): the sender job then does not touch the outbox. */
  readonly delivers: boolean;
  send(message: OutgoingMail): Promise<{ providerMessageId: string }>;
}

/** Records messages in memory. For tests and the development transport. `failNext` makes the next sends throw (to test retries). */
export class MemoryMailTransport implements MailTransport {
  readonly delivers = true;
  readonly sent: OutgoingMail[] = [];
  failNext = 0;
  async send(message: OutgoingMail): Promise<{ providerMessageId: string }> {
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error("simulated provider failure");
    }
    this.sent.push(message);
    return { providerMessageId: `mem-${this.sent.length}` };
  }
}

export const unconfiguredTransport: MailTransport = {
  delivers: false,
  async send() {
    throw new Error("no mail provider is configured");
  },
};

const g = globalThis as unknown as { __licensehubDevMail?: MemoryMailTransport };
/** The development-only transport (one per process, surviving hot reload). */
export const devMailTransport = (): MemoryMailTransport => (g.__licensehubDevMail ??= new MemoryMailTransport());

/** SMTP when SMTP_URL and MAIL_FROM are set (any environment); else the development memory transport under `next dev`; else nothing is delivered. */
export const defaultMailTransport = (env: Record<string, string | undefined> = process.env): MailTransport => {
  const smtp = smtpConfig(env);
  if (smtp) return createSmtpTransport(smtp);
  return env.NODE_ENV === "development" ? devMailTransport() : unconfiguredTransport;
};

// The email boundary. Authentication needs to send two messages (verify your address, reset your password);
// HOW they are delivered is a later phase. Nothing here talks to a real mail provider.
//
//   production / default   `unconfiguredSender`: drops the message and logs only that a message of that type
//                          was not delivered. The token is NEVER logged. Until the email phase, verification
//                          and reset links cannot reach a real inbox, which docs/AUTHENTICATION.md states.
//   tests                  `MemoryEmailSender`, injected explicitly.
//   `next dev` only        `devOutbox`: an in-process list the developer can read at /api/dev/outbox, which
//                          answers 404 in every other environment. DEVELOPMENT ONLY: it holds raw tokens.

import { log } from "../logger";

export interface EmailMessage {
  to: string;
  name: string | null;
  token: string;
  expiresAt: Date;
}

export interface EmailSender {
  sendVerificationEmail(message: EmailMessage): Promise<void>;
  sendPasswordResetEmail(message: EmailMessage): Promise<void>;
}

export interface SentEmail {
  kind: "verification" | "password_reset";
  to: string;
  token: string;
  expiresAt: Date;
}

/** Records messages in memory. For tests and the development outbox. */
export class MemoryEmailSender implements EmailSender {
  readonly sent: SentEmail[] = [];
  async sendVerificationEmail(m: EmailMessage) {
    this.sent.push({ kind: "verification", to: m.to, token: m.token, expiresAt: m.expiresAt });
  }
  async sendPasswordResetEmail(m: EmailMessage) {
    this.sent.push({ kind: "password_reset", to: m.to, token: m.token, expiresAt: m.expiresAt });
  }
  last(kind: SentEmail["kind"], to?: string): SentEmail | undefined {
    return [...this.sent].reverse().find((e) => e.kind === kind && (!to || e.to === to));
  }
}

export const unconfiguredSender: EmailSender = {
  async sendVerificationEmail() {
    log("warn", "email.not_configured", { type: "verification" });
  },
  async sendPasswordResetEmail() {
    log("warn", "email.not_configured", { type: "password_reset" });
  },
};

const g = globalThis as unknown as { __licensehubDevOutbox?: MemoryEmailSender };
/** The development-only outbox (one per process, surviving hot reload). Never used unless NODE_ENV is "development". */
export const devOutbox = (): MemoryEmailSender => (g.__licensehubDevOutbox ??= new MemoryEmailSender());

export const defaultEmailSender = (env: Record<string, string | undefined> = process.env): EmailSender => (env.NODE_ENV === "development" ? devOutbox() : unconfiguredSender);

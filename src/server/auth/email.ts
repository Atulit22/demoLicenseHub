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
import { createSmtpEmailSender, smtpConfig } from "../mail/smtp";

export interface EmailMessage {
  to: string;
  name: string | null;
  token: string;
  expiresAt: Date;
}

export interface AdminInvitationMessage extends EmailMessage {
  /** Display name of the administrator who invited them. */
  invitedBy: string;
  role: "admin" | "super_admin";
}

export interface EmailSender {
  sendVerificationEmail(message: EmailMessage): Promise<void>;
  sendPasswordResetEmail(message: EmailMessage): Promise<void>;
  /** Administrator password reset. The provider builds the link (/admin/reset-password#token=...; a fragment, so the token never reaches a server log or Referer) from NEXT_PUBLIC_SITE_URL, never from a request header. */
  sendAdminPasswordResetEmail(message: EmailMessage): Promise<void>;
  /** Administrator invitation (/admin/accept-invite#token=...). */
  sendAdminInvitationEmail(message: AdminInvitationMessage): Promise<void>;
  /**
   * false = this sender does NOT deliver anything (no provider is configured). Flows that depend on delivery use it to say so honestly
   * (the invitation screen then offers the link for manual hand-over) instead of pretending a message was sent. Absent = it delivers.
   */
  readonly delivers?: boolean;
}

export interface SentEmail {
  kind: "verification" | "password_reset" | "admin_password_reset" | "admin_invitation";
  to: string;
  token: string;
  expiresAt: Date;
  role?: "admin" | "super_admin";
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
  async sendAdminPasswordResetEmail(m: EmailMessage) {
    this.sent.push({ kind: "admin_password_reset", to: m.to, token: m.token, expiresAt: m.expiresAt });
  }
  async sendAdminInvitationEmail(m: AdminInvitationMessage) {
    this.sent.push({ kind: "admin_invitation", to: m.to, token: m.token, expiresAt: m.expiresAt, role: m.role });
  }
  last(kind: SentEmail["kind"], to?: string): SentEmail | undefined {
    return [...this.sent].reverse().find((e) => e.kind === kind && (!to || e.to === to));
  }
}

export const unconfiguredSender: EmailSender = {
  delivers: false,
  async sendVerificationEmail() {
    log("warn", "email.not_configured", { type: "verification" });
  },
  async sendPasswordResetEmail() {
    log("warn", "email.not_configured", { type: "password_reset" });
  },
  async sendAdminPasswordResetEmail() {
    log("warn", "email.not_configured", { type: "admin_password_reset" });
  },
  async sendAdminInvitationEmail() {
    log("warn", "email.not_configured", { type: "admin_invitation" });
  },
};

const g = globalThis as unknown as { __licensehubDevOutbox?: MemoryEmailSender };
/** The development-only outbox (one per process, surviving hot reload). Never used unless NODE_ENV is "development". */
export const devOutbox = (): MemoryEmailSender => (g.__licensehubDevOutbox ??= new MemoryEmailSender());

/** SMTP when SMTP_URL, MAIL_FROM and NEXT_PUBLIC_SITE_URL are set; else the development outbox under `next dev`; else nothing is delivered. */
export const defaultEmailSender = (env: Record<string, string | undefined> = process.env): EmailSender => {
  const smtp = smtpConfig(env);
  const site = env.NEXT_PUBLIC_SITE_URL?.trim();
  if (smtp && site) return createSmtpEmailSender(smtp, site);
  return env.NODE_ENV === "development" ? devOutbox() : unconfiguredSender;
};

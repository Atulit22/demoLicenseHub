// Real email delivery over SMTP, provider-neutral: Amazon SES, Postmark, Resend, SendGrid, Mailgun and most others accept SMTP, so choosing
// or changing the provider is configuration, not code.
//
//   SMTP_URL   smtps://USER:PASSWORD@smtp.example.com:465   (or smtp://...:587 for STARTTLS)
//   MAIL_FROM  "LicenseHub <no-reply@your-domain>"          (a sender on a domain verified with the provider: SPF, DKIM, DMARC)
//
// Both must be set; otherwise the unconfigured / development transports in transport.ts and auth/email.ts stay in force.
// Two paths share the transport: the transactional outbox (order and support emails, retried by the send-emails job) and the token emails
// (verification, password reset, admin invitation), which are sent immediately because their links expire.

import nodemailer, { type Transporter } from "nodemailer";
import type { AdminInvitationMessage, EmailMessage, EmailSender } from "../auth/email";
import { log } from "../logger";
import type { MailTransport, OutgoingMail } from "./transport";

export interface SmtpConfig {
  url: string;
  from: string;
}

/** The SMTP settings from the environment, or null when not (fully) configured. Never logs the URL (it holds the password). */
export function smtpConfig(env: Record<string, string | undefined>): SmtpConfig | null {
  const url = env.SMTP_URL?.trim();
  const from = env.MAIL_FROM?.trim();
  if (!url || !from) return null;
  if (!/^smtps?:\/\//.test(url)) {
    log("error", "email.smtp_url_invalid", {});
    return null;
  }
  return { url, from };
}

const g = globalThis as unknown as { __licensehubSmtp?: { key: string; t: Transporter } };
function transporter(c: SmtpConfig): Transporter {
  if (g.__licensehubSmtp?.key !== c.url) g.__licensehubSmtp = { key: c.url, t: nodemailer.createTransport(c.url) };
  return g.__licensehubSmtp.t;
}

/** The outbox transport. The outbox id becomes the Message-ID, so a resend after a crash is recognisable as the same message. */
export function createSmtpTransport(c: SmtpConfig, t: Pick<Transporter, "sendMail"> = transporter(c)): MailTransport {
  const domain = c.from.match(/@([^>\s]+)/)?.[1] ?? "licensehub.invalid";
  return {
    delivers: true,
    async send(m: OutgoingMail) {
      const info = await t.sendMail({ from: c.from, to: m.to, subject: m.subject, text: m.text, ...(m.html ? { html: m.html } : {}), messageId: `<${m.messageKey}@${domain}>` });
      return { providerMessageId: String(info.messageId ?? m.messageKey) };
    },
  };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const hours = (d: Date) => Math.max(1, Math.round((d.getTime() - Date.now()) / 3_600_000));

function linkMail(subject: string, intro: string, action: string, url: string, expiresAt: Date, outro: string) {
  const text = `${intro}\n\n${action}: ${url}\n\nThis link works once and expires in about ${hours(expiresAt)} hour(s).\n\n${outro}\n`;
  const html = `<p>${esc(intro)}</p><p><a href="${esc(url)}">${esc(action)}</a></p><p style="color:#666;font-size:12px">This link works once and expires in about ${hours(expiresAt)} hour(s).</p><p style="color:#666;font-size:12px">${esc(outro)}</p>`;
  return { subject, text, html };
}

/**
 * Token emails over SMTP. Links put the token in the URL FRAGMENT (#token=...), which browsers never send to a server, matching the
 * pages that read them. The site address comes from NEXT_PUBLIC_SITE_URL, never from a request.
 */
export function createSmtpEmailSender(c: SmtpConfig, siteUrl: string, t: Pick<Transporter, "sendMail"> = transporter(c)): EmailSender {
  const base = siteUrl.replace(/\/$/, "");
  const send = async (to: string, m: { subject: string; text: string; html: string }) => {
    await t.sendMail({ from: c.from, to, subject: m.subject, text: m.text, html: m.html });
  };
  const ignored = "If you did not ask for this, you can ignore this email.";
  return {
    delivers: true,
    async sendVerificationEmail(m: EmailMessage) {
      await send(m.to, linkMail("Confirm your email address", `Hello${m.name ? ` ${m.name}` : ""}, please confirm your email address for your LicenseHub account.`, "Confirm my email address", `${base}/verify-email#token=${encodeURIComponent(m.token)}`, m.expiresAt, ignored));
    },
    async sendPasswordResetEmail(m: EmailMessage) {
      await send(m.to, linkMail("Reset your password", "Someone (hopefully you) asked to reset the password of your LicenseHub account.", "Choose a new password", `${base}/reset-password#token=${encodeURIComponent(m.token)}`, m.expiresAt, ignored));
    },
    async sendAdminPasswordResetEmail(m: EmailMessage) {
      await send(m.to, linkMail("Reset your LicenseHub admin password", "A password reset was requested for your LicenseHub administrator account.", "Choose a new password", `${base}/admin/reset-password#token=${encodeURIComponent(m.token)}`, m.expiresAt, ignored));
    },
    async sendAdminInvitationEmail(m: AdminInvitationMessage) {
      await send(m.to, linkMail("You have been invited to the LicenseHub console", `${m.invitedBy} invited you to the LicenseHub administration console as ${m.role === "super_admin" ? "a super administrator" : "an administrator"}.`, "Accept the invitation", `${base}/admin/accept-invite#token=${encodeURIComponent(m.token)}`, m.expiresAt, "If you were not expecting this invitation, ignore this email."));
    },
  };
}

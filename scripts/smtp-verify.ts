// Verification of a REAL SMTP provider (the external-SMTP run in docs/SMTP-EXTERNAL-VERIFICATION.md). Never prints SMTP_URL or any secret.
//
//   npm run smtp:verify -- --offline                    checks SMTP_URL / MAIL_FROM shape only; no network
//   npm run smtp:verify                                 also opens a connection and authenticates (transporter.verify); sends NOTHING
//   npm run smtp:verify -- --send-to you@test-mailbox   ALSO sends ONE clearly marked test message through the application's own transport
//
// The recipient must be a mailbox you own (a dedicated test mailbox). The message contains no order, customer or licence data.
// Exit: 0 = all requested checks passed, 1 = a check failed, 3 = SMTP is not configured (nothing to verify).

import { config as loadDotenv } from "dotenv";
import nodemailer from "nodemailer";
import { createSmtpTransport, smtpConfig } from "../src/server/mail/smtp.ts";

loadDotenv({ path: ".env.local", quiet: true });
loadDotenv({ quiet: true });

const argv = process.argv.slice(2);
const offline = argv.includes("--offline");
const sendIdx = argv.indexOf("--send-to");
const sendTo = sendIdx >= 0 ? argv[sendIdx + 1]?.trim() : undefined;
const env = process.env as Record<string, string | undefined>;
const out: string[] = [];
const say = (level: "PASS" | "FAIL" | "SKIP" | "INFO", msg: string) => out.push(`${level.padEnd(4)}  ${msg}`);
const finish = (code: number): never => {
  console.log(out.join("\n"));
  process.exit(code);
};

const url = env.SMTP_URL?.trim() ?? "";
const from = env.MAIL_FROM?.trim() ?? "";
if (!url && !from) {
  say("SKIP", "SMTP_URL and MAIL_FROM are not set: nothing to verify (external SMTP stays BLOCKED).");
  finish(3);
}
if (!url) say("FAIL", "SMTP_URL is not set");
else if (!/^smtps?:\/\//.test(url)) say("FAIL", "SMTP_URL must start with smtp:// (STARTTLS, port 587) or smtps:// (port 465)");
else {
  const u = new URL(url);
  say("PASS", `SMTP_URL shape ok: ${u.protocol}//<credentials hidden>@${u.hostname}:${u.port || "(default)"}`);
  if (u.protocol === "smtp:" && u.port === "25") say("INFO", "port 25 is often blocked by hosts and is not recommended for submission");
  if (/^(127\.|localhost|0\.0\.0\.0)/.test(u.hostname)) say("INFO", "this host is local: a local sink is NOT an external provider and must not be recorded as one");
  if (!u.username || !u.password) say("FAIL", "SMTP_URL carries no user name and password (most providers require authentication)");
}
if (!from) say("FAIL", "MAIL_FROM is not set");
else if (!/@[A-Za-z0-9.-]+\.[A-Za-z]{2,}>?$/.test(from)) say("FAIL", 'MAIL_FROM must end in a sender on a domain you control, e.g. "Tresbizz <no-reply@your-domain>"');
else say("PASS", `MAIL_FROM sender domain: ${from.match(/@([^>\s]+)/)?.[1]}`);
if (out.some((l) => l.startsWith("FAIL"))) finish(1);
if (offline) {
  say("INFO", "offline: no connection was made; this is NOT provider verification");
  finish(0);
}

const cfg = smtpConfig(env);
if (!cfg) {
  say("FAIL", "smtpConfig() refused the configuration");
  finish(1);
}
try {
  await nodemailer.createTransport(cfg!.url).verify();
  say("PASS", "connected and authenticated with the provider (verify); nothing was sent");
} catch (e) {
  say("FAIL", `connection or authentication failed: ${e instanceof Error ? e.message.replace(url, "<hidden>").slice(0, 160) : "unknown"}`);
  finish(1);
}
if (sendTo === undefined) {
  say("SKIP", "no --send-to: no message sent. Add --send-to <your test mailbox> for the delivery check.");
  finish(0);
}
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sendTo!)) {
  say("FAIL", "--send-to needs one e-mail address");
  finish(1);
}
try {
  const key = `smtp-verify-${Date.now()}`;
  const r = await createSmtpTransport(cfg!).send({ messageKey: key, to: sendTo!, subject: `Tresbizz SMTP verification ${new Date().toISOString()}`, text: "Test message from scripts/smtp-verify.ts. It contains no order, customer or licence data. If you did not expect it, ignore it.\n", html: null });
  say("PASS", `provider accepted one message for the test mailbox (provider message id: ${r.providerMessageId}). Acceptance is NOT delivery: open the mailbox and follow docs/SMTP-EXTERNAL-VERIFICATION.md.`);
  finish(0);
} catch (e) {
  say("FAIL", `send failed: ${e instanceof Error ? e.message.replace(url, "<hidden>").slice(0, 160) : "unknown"}`);
  finish(1);
}

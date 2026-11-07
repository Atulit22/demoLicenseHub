import assert from "node:assert/strict";
import { test } from "node:test";
import { createSmtpEmailSender, createSmtpTransport, smtpConfig } from "./smtp";

type Sent = { from: string; to: string; subject: string; text: string; html?: string; messageId?: string };
const fakeTransporter = () => {
  const sent: Sent[] = [];
  return { sent, t: { sendMail: async (m: Sent) => (sent.push(m), { messageId: m.messageId ?? "<x@y>" }) } as never };
};
const C = { url: "smtps://u:p@smtp.example.test:465", from: "LicenseHub <no-reply@example.test>" };

test("SMTP is configured only with both a smtp(s) URL and a sender", () => {
  assert.equal(smtpConfig({}), null);
  assert.equal(smtpConfig({ SMTP_URL: C.url }), null);
  assert.equal(smtpConfig({ SMTP_URL: "http://x", MAIL_FROM: C.from }), null);
  assert.deepEqual(smtpConfig({ SMTP_URL: C.url, MAIL_FROM: C.from }), C);
});

test("the outbox transport sends from the configured sender and uses the outbox id as Message-ID", async () => {
  const { sent, t } = fakeTransporter();
  const out = await createSmtpTransport(C, t).send({ messageKey: "out_1", to: "a@example.test", subject: "S", text: "T", html: null });
  assert.equal(sent[0].from, C.from);
  assert.equal(sent[0].messageId, "<out_1@example.test>");
  assert.equal(out.providerMessageId, "<out_1@example.test>");
});

test("token emails link to the site with the token in the fragment, never in the query", async () => {
  const { sent, t } = fakeTransporter();
  const s = createSmtpEmailSender(C, "https://shop.example.test/", t);
  const expiresAt = new Date(Date.now() + 3_600_000);
  await s.sendVerificationEmail({ to: "a@example.test", name: "Ann", token: "tok_123", expiresAt });
  await s.sendPasswordResetEmail({ to: "a@example.test", name: null, token: "tok_456", expiresAt });
  await s.sendAdminInvitationEmail({ to: "b@example.test", name: null, token: "tok_789", expiresAt, invitedBy: "Root", role: "admin" });
  assert.match(sent[0].text, /https:\/\/shop\.example\.test\/verify-email#token=tok_123/);
  assert.match(sent[1].text, /\/reset-password#token=tok_456/);
  assert.match(sent[2].text, /\/admin\/accept-invite#token=tok_789/);
  assert.ok(sent.every((m) => !m.text.includes("?token=")));
  assert.equal(s.delivers, true);
});
